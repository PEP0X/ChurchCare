pub mod font;
pub mod resolver;
pub mod stamper;
pub mod typography;

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use lopdf::{dictionary, Document, Object, ObjectId};
use rustybuzz::Face;
use serde_json::Value;

use self::font::embed_truetype_font;
use self::resolver::resolve_field_value;
use self::stamper::{
    create_check_stream, create_image_draw_stream, create_text_stream, embed_image_xobject,
    pct_to_pdf_rect, StampingContext,
};

// Embed fonts, default layout & base template PDF directly into binary for 0ms loading & 100% offline portability
const REGULAR_FONT_BYTES: &[u8] = include_bytes!("../../../fonts/IBMPlexSansArabic-Regular.ttf");
const BOLD_FONT_BYTES: &[u8] = include_bytes!("../../../fonts/IBMPlexSansArabic-Bold.ttf");
const DEFAULT_LAYOUT_JSON: &str = include_str!("../config/document_layout.json");
const EMBEDDED_TEMPLATE_PDF: &[u8] = include_bytes!("../../../بحث أخوة الرب 2026 V3.pdf");

static TEMPLATE_BYTES: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
static DEFAULT_LAYOUT: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Locates the base template PDF across known deployment and dev locations
pub fn find_template_pdf() -> Result<PathBuf, String> {
    let filename = "بحث أخوة الرب 2026 V3.pdf";

    // 1. Environment variable override
    if let Ok(env_path) = std::env::var("TEMPLATE_PDF_PATH") {
        let p = PathBuf::from(env_path);
        if p.exists() {
            return Ok(p);
        }
    }

    // 2. Candidate paths
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));

    let candidates = [
        PathBuf::from(filename),
        PathBuf::from(format!("../{}", filename)),
        exe_dir.join(filename),
        exe_dir.join("_up_").join(filename),
        exe_dir.join("resources").join(filename),
        exe_dir.join("resources").join("_up_").join(filename),
        exe_dir.join("../Resources").join(filename),
        exe_dir.join("../Resources").join("_up_").join(filename),
        PathBuf::from("src-tauri").join(filename),
        PathBuf::from("../src-tauri").join(filename),
    ];

    for c in &candidates {
        if c.exists() {
            return Ok(c.clone());
        }
    }

    Err(format!(
        "لم يتم العثور على ملف قالب PDF الأصلي ('{}') في مسارات المشروع أو المجلد المرفق.",
        filename
    ))
}

/// Cached access to template PDF bytes in memory for ultra-fast (sub-millisecond) loads.
/// Uses an external template if overridden via TEMPLATE_PDF_PATH or found on disk,
/// and seamlessly falls back to the compile-time embedded template PDF (guaranteed never to fail).
pub fn get_template_bytes() -> Result<&'static [u8], String> {
    if let Some(bytes) = TEMPLATE_BYTES.get() {
        return Ok(bytes.as_slice());
    }
    if let Ok(path) = find_template_pdf() {
        if let Ok(bytes) = fs::read(&path) {
            let _ = TEMPLATE_BYTES.set(bytes);
            if let Some(cached) = TEMPLATE_BYTES.get() {
                return Ok(cached.as_slice());
            }
        }
    }
    Ok(EMBEDDED_TEMPLATE_PDF)
}

/// Helper to ensure a page dictionary has a valid `/Resources` dictionary with `/Font` and `/XObject`
fn ensure_page_resources(
    doc: &mut Document,
    page_id: ObjectId,
    regular_font_id: ObjectId,
    bold_font_id: ObjectId,
) -> Result<(), String> {
    let page_obj = doc.get_object_mut(page_id).map_err(|e| format!("{:?}", e))?;
    let page_dict = page_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;

    if !page_dict.has(b"Resources") {
        page_dict.set("Resources", Object::Dictionary(lopdf::Dictionary::new()));
    }

    // Resources might be an inline dictionary or a reference
    let resources_val = page_dict.get(b"Resources").map_err(|e| format!("{:?}", e))?.clone();

    match resources_val {
        Object::Reference(res_id) => {
            let res_obj = doc.get_object_mut(res_id).map_err(|e| format!("{:?}", e))?;
            let res_dict = res_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;
            inject_fonts_into_res_dict(res_dict, regular_font_id, bold_font_id);
        }
        Object::Dictionary(mut d) => {
            inject_fonts_into_res_dict(&mut d, regular_font_id, bold_font_id);
            let page_obj = doc.get_object_mut(page_id).map_err(|e| format!("{:?}", e))?;
            let page_dict = page_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;
            page_dict.set("Resources", Object::Dictionary(d));
        }
        _ => {}
    }

    Ok(())
}

fn inject_fonts_into_res_dict(
    res_dict: &mut lopdf::Dictionary,
    reg_id: ObjectId,
    bold_id: ObjectId,
) {
    if !res_dict.has(b"Font") {
        res_dict.set("Font", Object::Dictionary(lopdf::Dictionary::new()));
    }
    if let Ok(font_dict) = res_dict.get_mut(b"Font").and_then(|o| o.as_dict_mut()) {
        font_dict.set("F_Regular", Object::Reference(reg_id));
        font_dict.set("F_Bold", Object::Reference(bold_id));
    }
}

fn inject_xobject_into_page(
    doc: &mut Document,
    page_id: ObjectId,
    name: &str,
    xobj_id: ObjectId,
) -> Result<(), String> {
    let page_obj = doc.get_object_mut(page_id).map_err(|e| format!("{:?}", e))?;
    let page_dict = page_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;
    let resources_val = page_dict.get(b"Resources").map_err(|e| format!("{:?}", e))?.clone();

    match resources_val {
        Object::Reference(res_id) => {
            let res_obj = doc.get_object_mut(res_id).map_err(|e| format!("{:?}", e))?;
            let res_dict = res_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;
            if !res_dict.has(b"XObject") {
                res_dict.set("XObject", Object::Dictionary(lopdf::Dictionary::new()));
            }
            if let Ok(xo_dict) = res_dict.get_mut(b"XObject").and_then(|o| o.as_dict_mut()) {
                xo_dict.set(name, Object::Reference(xobj_id));
            }
        }
        Object::Dictionary(mut d) => {
            if !d.has(b"XObject") {
                d.set("XObject", Object::Dictionary(lopdf::Dictionary::new()));
            }
            if let Ok(xo_dict) = d.get_mut(b"XObject").and_then(|o| o.as_dict_mut()) {
                xo_dict.set(name, Object::Reference(xobj_id));
            }
            let page_obj = doc.get_object_mut(page_id).map_err(|e| format!("{:?}", e))?;
            let page_dict = page_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;
            page_dict.set("Resources", Object::Dictionary(d));
        }
        _ => {}
    }
    Ok(())
}

/// Appends raw bytes into a page's `/Contents` stream
fn append_content_to_page(doc: &mut Document, page_id: ObjectId, bytes: Vec<u8>) -> Result<(), String> {
    if bytes.is_empty() {
        return Ok(());
    }

    let stream = lopdf::Stream::new(dictionary! { "Length" => Object::Integer(bytes.len() as i64) }, bytes);
    let new_stream_id = doc.add_object(Object::Stream(stream));

    let page_obj = doc.get_object_mut(page_id).map_err(|e| format!("{:?}", e))?;
    let page_dict = page_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;

    if let Ok(contents) = page_dict.get(b"Contents") {
        match contents {
            Object::Reference(old_id) => {
                let old_ref = *old_id;
                page_dict.set("Contents", Object::Array(vec![Object::Reference(old_ref), Object::Reference(new_stream_id)]));
            }
            Object::Array(arr) => {
                let mut new_arr = arr.clone();
                new_arr.push(Object::Reference(new_stream_id));
                page_dict.set("Contents", Object::Array(new_arr));
            }
            _ => {
                page_dict.set("Contents", Object::Reference(new_stream_id));
            }
        }
    } else {
        page_dict.set("Contents", Object::Reference(new_stream_id));
    }

    Ok(())
}

fn append_page_to_catalog(doc: &mut Document, new_page_id: ObjectId) -> Result<(), String> {
    let catalog = doc.catalog().map_err(|e| format!("{:?}", e))?;
    let pages_id = catalog
        .get(b"Pages")
        .and_then(|o| o.as_reference())
        .map_err(|e| format!("Catalog missing Pages reference: {:?}", e))?;

    let pages_obj = doc.get_object_mut(pages_id).map_err(|e| format!("{:?}", e))?;
    let pages_dict = pages_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;

    if let Ok(kids) = pages_dict.get_mut(b"Kids").and_then(|k| k.as_array_mut()) {
        kids.push(Object::Reference(new_page_id));
    } else {
        pages_dict.set("Kids", Object::Array(vec![Object::Reference(new_page_id)]));
    }

    let count = pages_dict.get(b"Count").and_then(|c| c.as_i64()).unwrap_or(0);
    pages_dict.set("Count", Object::Integer(count + 1));

    let page_obj = doc.get_object_mut(new_page_id).map_err(|e| format!("{:?}", e))?;
    let page_dict = page_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;
    page_dict.set("Parent", Object::Reference(pages_id));

    Ok(())
}

/// The main Native Rust PDF generation function
pub fn generate_pdf_native(payload_json: &str) -> Result<String, String> {
    let start_time = Instant::now();

    let root_val: Value = serde_json::from_str(payload_json)
        .map_err(|e| format!("خطأ في قراءة بيانات JSON المرسلة: {}", e))?;

    // Robust extraction: support both direct payload and JSON-RPC nested params
    let params = root_val.get("params").unwrap_or(&root_val);
    let mut data_owned = params.get("data").unwrap_or(params).clone();
    // Merge top-level ID image fields from params if present (matches legacy RPC format)
    if let Some(obj) = data_owned.as_object_mut() {
        for key in [
            "husband_id_image",
            "husband_id_back_image",
            "wife_id_image",
            "wife_id_back_image",
        ] {
            if !obj.contains_key(key) {
                if let Some(v) = params.get(key) {
                    if !v.is_null() {
                        obj.insert(key.to_string(), v.clone());
                    }
                }
            }
        }
    }
    let data = &data_owned;
    let default_layout_val = DEFAULT_LAYOUT
        .get_or_init(|| serde_json::from_str(DEFAULT_LAYOUT_JSON).unwrap_or(Value::Null));
    let layout = params
        .get("layout")
        .filter(|l| !l.is_null())
        .or(Some(default_layout_val));
    let output_path_opt = params
        .get("output_path")
        .or_else(|| root_val.get("output_path"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty());

    // 1. Locate and load base template PDF directly from memory cache (0ms I/O)
    let template_bytes = get_template_bytes()?;
    let mut doc = Document::load_mem(template_bytes)
        .map_err(|e| format!("فشل تحميل ملف قالب الـ PDF الأصلي من الذاكرة: {:?}", e))?;

    // 2. Parse embedded TrueType faces for HarfBuzz shaping
    let regular_face = Face::from_slice(REGULAR_FONT_BYTES, 0)
        .ok_or_else(|| "فشل قراءة خط IBM Plex Sans Regular".to_string())?;
    let bold_face = Face::from_slice(BOLD_FONT_BYTES, 0)
        .ok_or_else(|| "فشل قراءة خط IBM Plex Sans Bold".to_string())?;

    // 3. Embed TrueType fonts as Type0 in the PDF Document
    let regular_font_info = embed_truetype_font(&mut doc, REGULAR_FONT_BYTES, "F_Regular")?;
    let bold_font_info = embed_truetype_font(&mut doc, BOLD_FONT_BYTES, "F_Bold")?;

    let stamping_ctx = StampingContext {
        regular_face: &regular_face,
        bold_face: &bold_face,
        regular_font_name: "F_Regular",
        bold_font_name: "F_Bold",
    };

    // 4. Get pages list from template document
    let page_numbers = doc.get_pages();
    let mut image_counter = 0usize;

    // 5. Populate pages 1 to 6 using layout fields
    if let Some(pages_arr) = layout.and_then(|l| l.get("pages")).and_then(|p| p.as_array()) {
        for page_entry in pages_arr {
            let page_num = page_entry.get("page").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            if let Some(&page_id) = page_numbers.get(&page_num) {
                // Ensure page resources contain our embedded fonts
                ensure_page_resources(
                    &mut doc,
                    page_id,
                    regular_font_info.font_object_id,
                    bold_font_info.font_object_id,
                )?;

                let mut page_stream_bytes = Vec::new();

                if let Some(fields) = page_entry.get("fields").and_then(|f| f.as_array()) {
                    for field in fields {
                        let rect_obj = match field.get("rect") {
                            Some(r) => r,
                            None => continue,
                        };

                        let left = rect_obj.get("left").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                        let top = rect_obj.get("top").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                        let width = rect_obj.get("width").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                        let height = rect_obj.get("height").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;

                        if width <= 0.0 || height <= 0.0 {
                            continue;
                        }

                        let (x0, y0, x1, y1) = pct_to_pdf_rect(left, top, width, height);

                        let field_type = field.get("type").and_then(|v| v.as_str()).unwrap_or("text");
                        let binding = field.get("binding").and_then(|v| v.as_str()).unwrap_or("");
                        let field_id = field.get("id").and_then(|v| v.as_str()).unwrap_or("");
                        let is_bold = field.get("style").and_then(|s| s.get("bold")).and_then(|v| v.as_bool()).unwrap_or(false);
                        let max_fontsize = field.get("style").and_then(|s| s.get("fontSize")).and_then(|v| v.as_f64()).unwrap_or(10.5) as f32;

                        let val = resolve_field_value(data, binding, field_id);

                        if field_type == "image" {
                            if !val.is_empty() {
                                image_counter += 1;
                                if let Ok((img_id, res_name)) = embed_image_xobject(&mut doc, &val, image_counter) {
                                    let _ = inject_xobject_into_page(&mut doc, page_id, &res_name, img_id);
                                    let draw_bytes = create_image_draw_stream(&res_name, x0, y0, x1, y1);
                                    page_stream_bytes.extend(draw_bytes);
                                }
                            }
                            continue;
                        }

                        if field_type == "checkbox" {
                            let is_checked = val == "true" || val == "1" || val == "نعم";
                            if is_checked {
                                let check_bytes = create_check_stream(x0, y0, x1, y1, &stamping_ctx);
                                page_stream_bytes.extend(check_bytes);
                            }
                            continue;
                        }

                        if !val.is_empty() {
                            let text_bytes = create_text_stream(
                                &val,
                                x0,
                                y0,
                                x1,
                                y1,
                                is_bold,
                                max_fontsize,
                                2, // Right-to-Left Arabic alignment
                                &stamping_ctx,
                            );
                            page_stream_bytes.extend(text_bytes);
                        }
                    }
                }

                if !page_stream_bytes.is_empty() {
                    append_content_to_page(&mut doc, page_id, page_stream_bytes)?;
                }
            }
        }
    }

    // 6. Handle Duplicated Ledger Extra Pages (صفحات دفتر الصرف المكررة)
    if let Some(extra_pages) = data.get("extra_pages").and_then(|ep| ep.as_array()) {
        for ep in extra_pages {
            let ep_type = ep.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if ep_type == "duplicated_ledger" {
                // Page 6 is page number 6
                if let Some(&p6_id) = page_numbers.get(&6) {
                    // Clone Page 6 dictionary to create a new duplicate page in catalog
                    if let Ok(p6_dict) = doc.get_object(p6_id).and_then(|o| o.as_dict()).cloned() {
                        let new_page_id = doc.add_object(Object::Dictionary(p6_dict));
                        // Add new page to Document pages catalog
                        let _ = append_page_to_catalog(&mut doc, new_page_id);

                        // Ensure fonts in duplicate page
                        let _ = ensure_page_resources(
                            &mut doc,
                            new_page_id,
                            regular_font_info.font_object_id,
                            bold_font_info.font_object_id,
                        );

                        // If duplicate page has page6Data, stamp it onto the new duplicate page
                        if let Some(p6_data) = ep.get("page6Data") {
                            let mut dup_stream_bytes = Vec::new();
                            if let Some(p6_fields) = layout
                                .and_then(|l| l.get("pages"))
                                .and_then(|p| p.as_array())
                                .and_then(|arr| arr.iter().find(|p| p.get("page").and_then(|v| v.as_u64()) == Some(6)))
                                .and_then(|p| p.get("fields"))
                                .and_then(|f| f.as_array())
                            {
                                for field in p6_fields {
                                    let rect_obj = match field.get("rect") {
                                        Some(r) => r,
                                        None => continue,
                                    };
                                    let left = rect_obj.get("left").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                                    let top = rect_obj.get("top").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                                    let width = rect_obj.get("width").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                                    let height = rect_obj.get("height").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                                    let (x0, y0, x1, y1) = pct_to_pdf_rect(left, top, width, height);

                                    let binding = field.get("binding").and_then(|v| v.as_str()).unwrap_or("");
                                    let field_id = field.get("id").and_then(|v| v.as_str()).unwrap_or("");
                                    let val = resolve_field_value(p6_data, binding, field_id);
                                    if !val.is_empty() {
                                        let text_bytes = create_text_stream(
                                            &val,
                                            x0,
                                            y0,
                                            x1,
                                            y1,
                                            false,
                                            10.5,
                                            2,
                                            &stamping_ctx,
                                        );
                                        dup_stream_bytes.extend(text_bytes);
                                    }
                                }
                            }
                            if !dup_stream_bytes.is_empty() {
                                let _ = append_content_to_page(&mut doc, new_page_id, dup_stream_bytes);
                            }
                        }
                    }
                }
            } else if ep_type == "id_cards" || ep_type == "birth_certs" {
                let is_landscape = ep_type == "birth_certs";
                let page_w: f32 = if is_landscape { 841.89 } else { 595.28 };
                let page_h: f32 = if is_landscape { 595.28 } else { 841.89 };

                let blank_page = dictionary! {
                    "Type" => "Page",
                    "MediaBox" => Object::Array(vec![
                        Object::Real(0.0),
                        Object::Real(0.0),
                        Object::Real(page_w),
                        Object::Real(page_h),
                    ]),
                    "Resources" => Object::Dictionary(lopdf::Dictionary::new()),
                };
                let new_page_id = doc.add_object(Object::Dictionary(blank_page));
                let _ = append_page_to_catalog(&mut doc, new_page_id);
                let _ = ensure_page_resources(
                    &mut doc,
                    new_page_id,
                    regular_font_info.font_object_id,
                    bold_font_info.font_object_id,
                );

                let church_name = data
                    .pointer("/page1/church_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let study_id = data
                    .pointer("/page1/church_study_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let family_head = data
                    .pointer("/page6/family_head_name")
                    .or_else(|| data.pointer("/page2/husband/name"))
                    .or_else(|| data.pointer("/page2/wife/name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();

                let mut stream_bytes = Vec::new();
                // White background + divider line (PDF y-axis is bottom-up)
                let divider_y = page_h - 54.0;
                stream_bytes.extend(
                    format!(
                        "q 1 1 1 rg 0 0 {:.2} {:.2} re f 0.82 0.85 0.88 RG 0.8 w 36 {:.2} m {:.2} {:.2} l S Q\n",
                        page_w, page_h, divider_y, page_w - 36.0, divider_y
                    )
                    .as_bytes(),
                );

                let church_title = if church_name.is_empty() {
                    "خدمة أخوة الرب".to_string()
                } else {
                    format!("{} - خدمة أخوة الرب", church_name)
                };
                let page_title = if is_landscape {
                    "خدمة أخوة الرب - شهادات الميلاد"
                } else {
                    "خدمة أخوة الرب - صور بطاقات الرقم القومي"
                };

                stream_bytes.extend(create_text_stream(
                    &church_title,
                    36.0,
                    page_h - 32.0,
                    page_w - 36.0,
                    page_h - 14.0,
                    true,
                    9.5,
                    2,
                    &stamping_ctx,
                ));
                stream_bytes.extend(create_text_stream(
                    page_title,
                    220.0,
                    page_h - 50.0,
                    page_w - 36.0,
                    page_h - 30.0,
                    true,
                    12.5,
                    2,
                    &stamping_ctx,
                ));

                let mut header_meta = String::new();
                if !study_id.is_empty() {
                    header_meta.push_str(&format!("رقم البحث: #{}", study_id));
                }
                if !family_head.is_empty() {
                    if !header_meta.is_empty() {
                        header_meta.push_str("  |  ");
                    }
                    header_meta.push_str(&format!("رب الأسرة: {}", family_head));
                }
                if !header_meta.is_empty() {
                    stream_bytes.extend(create_text_stream(
                        &header_meta,
                        36.0,
                        page_h - 50.0,
                        320.0,
                        page_h - 32.0,
                        false,
                        8.5,
                        0,
                        &stamping_ctx,
                    ));
                }

                let images = ep.get("images").and_then(|v| v.as_array());
                let labels = ep.get("labels").and_then(|v| v.as_array());

                let (slots, cols, margin_x, margin_top, gap_x, gap_y, bottom_margin): (
                    usize,
                    usize,
                    f32,
                    f32,
                    f32,
                    f32,
                    f32,
                ) = if is_landscape {
                    (2, 2, 36.0, 64.0, 24.0, 0.0, 28.0)
                } else {
                    (8, 2, 36.0, 64.0, 16.0, 12.0, 32.0)
                };
                let rows = slots / cols;
                let box_w = (page_w - 2.0 * margin_x - (cols as f32 - 1.0) * gap_x) / cols as f32;
                let box_h = (page_h - margin_top - bottom_margin - (rows as f32 - 1.0) * gap_y) / rows as f32;

                for slot in 0..slots {
                    let row = slot / cols;
                    let col = slot % cols;
                    // RTL column order: col 0 is Right, col 1 is Left
                    let x0 = if col == 0 {
                        page_w - margin_x - box_w
                    } else {
                        margin_x
                    };
                    let top_from_top = margin_top + (row as f32) * (box_h + gap_y);
                    let y1 = page_h - top_from_top;
                    let y0 = y1 - box_h;

                    // Draw subtle frame
                    stream_bytes.extend(
                        format!(
                            "q 0.98 0.98 0.99 rg 0.78 0.82 0.88 RG 1 w {:.2} {:.2} {:.2} {:.2} re B Q\n",
                            x0, y0, box_w, box_h
                        )
                        .as_bytes(),
                    );

                    let default_label = if is_landscape {
                        format!("شهادة ميلاد رقم {}", slot + 1)
                    } else {
                        format!(
                            "بطاقة رقم {} {}",
                            slot + 1,
                            if slot % 2 == 0 { "(الوجه)" } else { "(الظهر)" }
                        )
                    };
                    let lbl = labels
                        .and_then(|arr| arr.get(slot))
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or(&default_label);

                    stream_bytes.extend(create_text_stream(
                        lbl,
                        x0 + 6.0,
                        y1 - 17.0,
                        x0 + box_w - 8.0,
                        y1 - 3.0,
                        true,
                        8.5,
                        2,
                        &stamping_ctx,
                    ));

                    if let Some(img_str) = images
                        .and_then(|arr| arr.get(slot))
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.trim().is_empty())
                    {
                        image_counter += 1;
                        if let Ok((img_id, res_name)) =
                            embed_image_xobject(&mut doc, img_str, image_counter)
                        {
                            let _ = inject_xobject_into_page(&mut doc, new_page_id, &res_name, img_id);
                            let draw_bytes = create_image_draw_stream(
                                &res_name,
                                x0 + 4.0,
                                y0 + 4.0,
                                x0 + box_w - 4.0,
                                y1 - 18.0,
                            );
                            stream_bytes.extend(draw_bytes);
                        }
                    }
                }

                if !stream_bytes.is_empty() {
                    let _ = append_content_to_page(&mut doc, new_page_id, stream_bytes);
                }
            }
        }
    }

    // 7. Output result to destination path or unique temp path (thread-safe for Rayon parallel batch)
    let final_dest = if let Some(target) = output_path_opt {
        PathBuf::from(target)
    } else {
        let temp_dir = std::env::temp_dir();
        let seq = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        temp_dir.join(format!(
            "تقرير_خدمة_الرعاية_{}_{}.pdf",
            chrono::Local::now().format("%Y%m%d_%H%M%S_%3f"),
            seq
        ))
    };

    if let Some(parent) = final_dest.parent() {
        let _ = fs::create_dir_all(parent);
    }

    doc.save(&final_dest)
        .map_err(|e| format!("فشل حفظ ملف الـ PDF الناتج: {:?}", e))?;

    let elapsed = start_time.elapsed();
    let file_size = fs::metadata(&final_dest).map(|m| m.len()).unwrap_or(0);
    let final_path_str = final_dest.to_string_lossy().to_string();

    let result_obj = serde_json::json!({
        "status": "success",
        "file_path": &final_path_str,
        "output_path": &final_path_str,
        "file_size_bytes": file_size,
        "size_bytes": file_size,
        "pages": doc.get_pages().len(),
        "elapsed_ms": elapsed.as_millis(),
        "engine": "native_rust_lopdf",
        "result": {
            "status": "success",
            "file_path": &final_path_str,
            "output_path": &final_path_str,
            "file_size_bytes": file_size,
            "size_bytes": file_size,
            "pages": doc.get_pages().len(),
            "elapsed_ms": elapsed.as_millis(),
            "engine": "native_rust_lopdf"
        }
    });

    Ok(result_obj.to_string())
}

/// Multi-threaded batch PDF generation powered by Rayon parallel processing
pub fn batch_export_native(
    cases_payloads: &[String],
    merged_file_path: Option<String>,
) -> Result<String, String> {
    use rayon::prelude::*;
    let start_time = Instant::now();

    if cases_payloads.is_empty() {
        return Err("قائمة الحالات المراد تصديرها فارغة".to_string());
    }

    // ⚡ Execute all cases in parallel across all CPU cores simultaneously
    let results: Result<Vec<String>, String> = cases_payloads
        .par_iter()
        .map(|payload| {
            let res_str = generate_pdf_native(payload)?;
            let v: Value = serde_json::from_str(&res_str)
                .map_err(|e| format!("خطأ في قراءة استجابة التوليد: {}", e))?;
            let path = v
                .get("output_path")
                .or_else(|| v.get("file_path"))
                .or_else(|| v.get("result").and_then(|r| r.get("output_path")))
                .or_else(|| v.get("result").and_then(|r| r.get("file_path")))
                .and_then(|p| p.as_str())
                .ok_or_else(|| "تعذر الحصول على مسار الملف الناتج".to_string())?;
            Ok(path.to_string())
        })
        .collect();

    let generated_paths = results?;

    // If merging is requested, merge all generated PDFs and clean up temp intermediates
    if let Some(ref merged_path) = merged_file_path {
        let merge_res = merge_pdfs_native(&generated_paths, merged_path);
        for p in &generated_paths {
            if p != merged_path {
                let _ = fs::remove_file(p);
            }
        }
        return merge_res;
    }

    let elapsed = start_time.elapsed();
    let result_obj = serde_json::json!({
        "status": "success",
        "count": generated_paths.len(),
        "elapsed_ms": elapsed.as_millis(),
        "paths": generated_paths
    });

    Ok(result_obj.to_string())
}

/// Scans a directory for .care and .json files recursively and returns their sorted paths
pub fn scan_care_files_in_dir(dir_path: &str) -> Result<Vec<String>, String> {
    use std::fs;
    use std::path::Path;

    let mut results = Vec::new();
    let root = Path::new(dir_path);
    if !root.exists() || !root.is_dir() {
        return Err(format!("المجلد غير موجود: {}", dir_path));
    }

    fn visit_dir(dir: &Path, results: &mut Vec<String>) -> std::io::Result<()> {
        if dir.is_dir() {
            for entry in fs::read_dir(dir)? {
                let entry = entry?;
                let path = entry.path();
                if path.is_dir() {
                    let _ = visit_dir(&path, results);
                } else if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
                    let ext_lower = ext.to_lowercase();
                    if ext_lower == "care" || ext_lower == "json" {
                        results.push(path.to_string_lossy().to_string());
                    }
                }
            }
        }
        Ok(())
    }

    visit_dir(root, &mut results).map_err(|e| format!("فشل مسح المجلد: {}", e))?;
    results.sort();
    Ok(results)
}

/// Merges multiple PDF files into a single unified print-ready master PDF document
pub fn merge_pdfs_native(input_paths: &[String], output_path: &str) -> Result<String, String> {
    use std::collections::BTreeMap;

    if input_paths.is_empty() {
        return Err("قائمة ملفات الـ PDF المراد دمجها فارغة.".to_string());
    }

    let start_time = Instant::now();
    let mut documents = Vec::new();

    for p in input_paths {
        let doc = Document::load(p).map_err(|e| format!("فشل قراءة ملف الـ PDF '{}': {:?}", p, e))?;
        documents.push(doc);
    }

    let mut max_id = 1;
    let mut documents_pages = BTreeMap::new();
    let mut documents_objects = BTreeMap::new();
    let mut document = Document::with_version("1.5");

    for mut doc in documents {
        doc.renumber_objects_with(max_id);
        max_id = doc.max_id + 1;

        for (_, object_id) in doc.get_pages() {
            if let Ok(obj) = doc.get_object(object_id) {
                documents_pages.insert(object_id, obj.to_owned());
            }
        }
        documents_objects.extend(doc.objects);
    }

    let mut catalog_object: Option<(ObjectId, Object)> = None;
    let mut pages_object: Option<(ObjectId, Object)> = None;

    for (object_id, object) in documents_objects.iter() {
        match object.type_name().unwrap_or("") {
            "Catalog" => {
                catalog_object = Some((
                    if let Some((id, _)) = catalog_object {
                        id
                    } else {
                        *object_id
                    },
                    object.clone(),
                ));
            }
            "Pages" => {
                if let Ok(dictionary) = object.as_dict() {
                    let mut dictionary = dictionary.clone();
                    if let Some((_, ref old_obj)) = pages_object {
                        if let Ok(old_dictionary) = old_obj.as_dict() {
                            dictionary.extend(old_dictionary);
                        }
                    }

                    pages_object = Some((
                        if let Some((id, _)) = pages_object {
                            id
                        } else {
                            *object_id
                        },
                        Object::Dictionary(dictionary),
                    ));
                }
            }
            "Page" | "Outlines" | "Outline" => {}
            _ => {
                document.objects.insert(*object_id, object.clone());
            }
        }
    }

    let pages_object = pages_object.ok_or_else(|| "لم يتم العثور على كائن الصفحات الرئيسي Pages.".to_string())?;
    let catalog_object = catalog_object.ok_or_else(|| "لم يتم العثور على كائن الفهرس الرئيسي Catalog.".to_string())?;

    for (object_id, object) in documents_pages.iter() {
        if let Ok(dictionary) = object.as_dict() {
            let mut dictionary = dictionary.clone();
            dictionary.set("Parent", pages_object.0);
            document.objects.insert(*object_id, Object::Dictionary(dictionary));
        }
    }

    if let Ok(dictionary) = pages_object.1.as_dict() {
        let mut dictionary = dictionary.clone();
        dictionary.set("Count", documents_pages.len() as u32);
        dictionary.set(
            "Kids",
            documents_pages
                .into_keys()
                .map(Object::Reference)
                .collect::<Vec<_>>(),
        );
        document.objects.insert(pages_object.0, Object::Dictionary(dictionary));
    }

    if let Ok(dictionary) = catalog_object.1.as_dict() {
        let mut dictionary = dictionary.clone();
        dictionary.set("Pages", pages_object.0);
        dictionary.remove(b"Outlines");
        document.objects.insert(catalog_object.0, Object::Dictionary(dictionary));
    }

    document.trailer.set("Root", catalog_object.0);
    document.max_id = document.objects.len() as u32;
    document.renumber_objects();
    document.adjust_zero_pages();
    document.compress();

    let out_path = PathBuf::from(output_path);
    if let Some(parent) = out_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    document.save(&out_path).map_err(|e| format!("فشل حفظ ملف الـ PDF المدمج: {:?}", e))?;

    let file_size = fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    let elapsed = start_time.elapsed();

    Ok(serde_json::json!({
        "status": "success",
        "file_path": out_path.to_string_lossy(),
        "file_size_bytes": file_size,
        "elapsed_ms": elapsed.as_millis(),
        "input_files_count": input_paths.len(),
    }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_generate_pdf_native_pipeline() {
        let test_payload = serde_json::json!({
            "data": {
                "page1": {
                    "church_name": "كنيسة الشهيد أبي سيفين بالقلج",
                    "study_date": "2026/09/24",
                    "church_study_id": "12345",
                    "cathedral_care_id": "67890",
                    "church_membership_id": "999"
                },
                "page2": {
                    "husband": {
                        "name": "مينا سامي إبراهيم",
                        "salary": "3500",
                        "status": "present"
                    },
                    "wife": {
                        "name": "مريم سمير جورج",
                        "salary": "1500"
                    }
                },
                "page4": {
                    "income": {
                        "church_aid": "2000",
                        "base_salary": "3500",
                        "side_project": "1200",
                        "relatives_aid": "1700",
                        "total_income": "8400 ج.م"
                    }
                }
            },
            "layout": {
                "pages": [
                    {
                        "page": 1,
                        "fields": [
                            {
                                "id": "p1_church",
                                "binding": "page1.church_name",
                                "type": "text",
                                "rect": { "left": 40.0, "top": 5.0, "width": 50.0, "height": 3.0 },
                                "style": { "fontSize": 12.0, "bold": true }
                            },
                            {
                                "id": "p1_id",
                                "binding": "page1.church_study_id",
                                "type": "text",
                                "rect": { "left": 10.0, "top": 5.0, "width": 20.0, "height": 3.0 }
                            }
                        ]
                    }
                ]
            }
        });

        let result_str = generate_pdf_native(&test_payload.to_string())
            .expect("Native Rust PDF Generation Failed");

        let result_json: serde_json::Value = serde_json::from_str(&result_str).unwrap();
        assert_eq!(result_json["status"], "success");
        let elapsed_ms = result_json["elapsed_ms"].as_u64().unwrap();
        let file_path = result_json["file_path"].as_str().unwrap();
        let file_size = result_json["file_size_bytes"].as_u64().unwrap();

        println!("=== NATIVE RUST PDF BENCHMARK ===");
        println!("File generated at: {}", file_path);
        println!("File size: {} bytes ({:.1} KB)", file_size, file_size as f64 / 1024.0);
        println!("ELAPSED TIME: {} ms", elapsed_ms);
        assert!(file_size > 100_000, "PDF size must be valid");
        assert!(std::path::Path::new(file_path).exists(), "Output PDF must exist");
    }

    #[test]
    fn test_merge_pdfs_native() {
        let test_payload = serde_json::json!({
            "data": { "page1": { "church_study_id": "1" } },
            "layout": { "pages": [] }
        });

        let pdf1 = generate_pdf_native(&test_payload.to_string()).unwrap();
        let pdf2 = generate_pdf_native(&test_payload.to_string()).unwrap();
        let path1 = serde_json::from_str::<serde_json::Value>(&pdf1).unwrap()["file_path"].as_str().unwrap().to_string();
        let path2 = serde_json::from_str::<serde_json::Value>(&pdf2).unwrap()["file_path"].as_str().unwrap().to_string();

        let out_merged = std::env::temp_dir().join("test_merged_output.pdf");
        let res_str = merge_pdfs_native(&[path1, path2], &out_merged.to_string_lossy()).unwrap();
        let res: serde_json::Value = serde_json::from_str(&res_str).unwrap();
        assert_eq!(res["status"], "success");
        assert!(out_merged.exists());
        let _ = std::fs::remove_file(out_merged);
    }

    #[test]
    fn test_batch_export_native_parallel() {
        let test_payload1 = serde_json::json!({
            "data": { "page1": { "church_study_id": "101" } },
            "layout": { "pages": [] }
        }).to_string();

        let test_payload2 = serde_json::json!({
            "data": { "page1": { "church_study_id": "102" } },
            "layout": { "pages": [] }
        }).to_string();

        let out_merged = std::env::temp_dir().join("test_batch_parallel_output.pdf");
        let res_str = batch_export_native(
            &[test_payload1, test_payload2],
            Some(out_merged.to_string_lossy().to_string())
        ).expect("Batch export parallel failed");

        let res: serde_json::Value = serde_json::from_str(&res_str).unwrap();
        assert_eq!(res["status"], "success");
        assert!(out_merged.exists());
        let _ = std::fs::remove_file(out_merged);
    }
}

