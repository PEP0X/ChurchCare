pub mod font;
pub mod resolver;
pub mod stamper;
pub mod typography;

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use lopdf::{dictionary, Document, Object, ObjectId};
use rustybuzz::Face;
use serde_json::Value;

use self::font::embed_truetype_font;
use self::resolver::{get_head_of_household_name, resolve_field_value};
use self::stamper::{
    create_check_stream, create_image_draw_stream, create_multiline_text_stream,
    create_text_stream, embed_image_xobject, pct_to_pdf_rect_sized, StampingContext,
    A4_HEIGHT_PT, A4_WIDTH_PT,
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

    // 2. Candidate paths (including Tauri v2 _up_ directory on Windows NSIS)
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

/// Strips all interactive AcroForm fields, widgets, and annotations from the PDF so
/// the exported document is a clean, flat, print-ready PDF (never an editable PDF form).
fn flatten_and_strip_forms(doc: &mut Document) {
    // 1. Remove /AcroForm from Catalog
    if let Ok(catalog_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) {
        if let Ok(Object::Dictionary(ref mut cat_dict)) = doc.get_object_mut(catalog_id) {
            cat_dict.remove(b"AcroForm");
        }
    }

    // 2. Remove /Annots from every page dictionary
    let page_ids: Vec<ObjectId> = doc.get_pages().values().copied().collect();
    for page_id in page_ids {
        if let Ok(Object::Dictionary(ref mut page_dict)) = doc.get_object_mut(page_id) {
            page_dict.remove(b"Annots");
        }
    }
}

/// Resolves a page's MediaBox width and height in PDF points (walking up /Parent if inherited)
fn get_page_dimensions(doc: &Document, page_id: ObjectId) -> (f32, f32) {
    let mut current_id = Some(page_id);
    for _ in 0..8 {
        let Some(oid) = current_id else { break };
        let Ok(Object::Dictionary(dict)) = doc.get_object(oid) else {
            break;
        };
        if let Ok(mb_obj) = dict.get(b"MediaBox") {
            let arr_opt = match mb_obj {
                Object::Array(a) => Some(a),
                Object::Reference(r) => doc.get_object(*r).ok().and_then(|o| o.as_array().ok()),
                _ => None,
            };
            if let Some(arr) = arr_opt {
                if arr.len() == 4 {
                    let to_f32 = |o: &Object| -> f32 {
                        match o {
                            Object::Real(f) => *f,
                            Object::Integer(i) => *i as f32,
                            _ => 0.0,
                        }
                    };
                    let w = (to_f32(&arr[2]) - to_f32(&arr[0])).abs();
                    let h = (to_f32(&arr[3]) - to_f32(&arr[1])).abs();
                    if w > 100.0 && h > 100.0 {
                        return (w, h);
                    }
                }
            }
        }
        current_id = dict.get(b"Parent").ok().and_then(|p| p.as_reference().ok());
    }
    (A4_WIDTH_PT, A4_HEIGHT_PT)
}

/// Extracts layout fields for a given 1-based page number.
/// Supports BOTH the real `document_layout.json` map format (`{"1": [...], "2": [...]}`)
/// AND the legacy array format (`{"pages": [{"page": 1, "fields": [...]}]}`).
fn extract_page_fields<'a>(layout: &'a Value, page_num: u32) -> Option<&'a Vec<Value>> {
    let key = page_num.to_string();
    if let Some(arr) = layout.get(&key).and_then(|v| v.as_array()) {
        return Some(arr);
    }
    if let Some(pages_arr) = layout.get("pages").and_then(|v| v.as_array()) {
        for entry in pages_arr {
            if entry.get("page").and_then(|v| v.as_u64()) == Some(page_num as u64) {
                if let Some(fields) = entry.get("fields").and_then(|f| f.as_array()) {
                    return Some(fields);
                }
            }
        }
    }
    None
}

fn layout_has_any_pages(layout: &Value) -> bool {
    (1..=6).any(|p| {
        extract_page_fields(layout, p)
            .map(|f| !f.is_empty())
            .unwrap_or(false)
    })
}

/// Helper to ensure a page dictionary has a valid `/Resources` dictionary with our embedded fonts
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

    let resources_val = page_dict
        .get(b"Resources")
        .map_err(|e| format!("{:?}", e))?
        .clone();

    match resources_val {
        Object::Reference(res_id) => {
            // Clone the referenced resource dict so multiple pages sharing a template
            // /Resources dict don't collide on XObject names (Im1, Im2...)
            let mut cloned_dict = doc
                .get_object(res_id)
                .and_then(|o| o.as_dict())
                .cloned()
                .unwrap_or_else(|_| lopdf::Dictionary::new());
            inject_fonts_into_res_dict(&mut cloned_dict, regular_font_id, bold_font_id);
            let new_res_id = doc.add_object(Object::Dictionary(cloned_dict));
            let page_obj = doc.get_object_mut(page_id).map_err(|e| format!("{:?}", e))?;
            let page_dict = page_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;
            page_dict.set("Resources", Object::Reference(new_res_id));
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
    let resources_val = page_dict
        .get(b"Resources")
        .map_err(|e| format!("{:?}", e))?
        .clone();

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

/// Wraps any existing page `/Contents` in `q ... Q` (isolating template CTM/clipping state)
/// and appends our overlay stream cleanly on top.
fn wrap_and_append_content_to_page(
    doc: &mut Document,
    page_id: ObjectId,
    overlay_bytes: Vec<u8>,
) -> Result<(), String> {
    if overlay_bytes.is_empty() {
        return Ok(());
    }

    let overlay_stream = lopdf::Stream::new(
        dictionary! { "Length" => Object::Integer(overlay_bytes.len() as i64) },
        overlay_bytes,
    );
    let overlay_id = doc.add_object(Object::Stream(overlay_stream));

    let existing_contents = doc
        .get_object(page_id)
        .and_then(|o| o.as_dict())
        .ok()
        .and_then(|d| d.get(b"Contents").ok())
        .cloned();

    match existing_contents {
        Some(Object::Reference(old_id)) => {
            let q_open = doc.add_object(Object::Stream(lopdf::Stream::new(
                dictionary! { "Length" => Object::Integer(2) },
                b"q\n".to_vec(),
            )));
            let q_close = doc.add_object(Object::Stream(lopdf::Stream::new(
                dictionary! { "Length" => Object::Integer(2) },
                b"Q\n".to_vec(),
            )));
            let page_dict = doc
                .get_object_mut(page_id)
                .map_err(|e| format!("{:?}", e))?
                .as_dict_mut()
                .map_err(|e| format!("{:?}", e))?;
            page_dict.set(
                "Contents",
                Object::Array(vec![
                    Object::Reference(q_open),
                    Object::Reference(old_id),
                    Object::Reference(q_close),
                    Object::Reference(overlay_id),
                ]),
            );
        }
        Some(Object::Array(mut arr)) => {
            let q_open = doc.add_object(Object::Stream(lopdf::Stream::new(
                dictionary! { "Length" => Object::Integer(2) },
                b"q\n".to_vec(),
            )));
            let q_close = doc.add_object(Object::Stream(lopdf::Stream::new(
                dictionary! { "Length" => Object::Integer(2) },
                b"Q\n".to_vec(),
            )));
            let mut wrapped = Vec::with_capacity(arr.len() + 3);
            wrapped.push(Object::Reference(q_open));
            wrapped.append(&mut arr);
            wrapped.push(Object::Reference(q_close));
            wrapped.push(Object::Reference(overlay_id));
            let page_dict = doc
                .get_object_mut(page_id)
                .map_err(|e| format!("{:?}", e))?
                .as_dict_mut()
                .map_err(|e| format!("{:?}", e))?;
            page_dict.set("Contents", Object::Array(wrapped));
        }
        _ => {
            let page_dict = doc
                .get_object_mut(page_id)
                .map_err(|e| format!("{:?}", e))?
                .as_dict_mut()
                .map_err(|e| format!("{:?}", e))?;
            page_dict.set("Contents", Object::Reference(overlay_id));
        }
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

    let count = pages_dict
        .get(b"Count")
        .and_then(|c| c.as_i64())
        .unwrap_or(0);
    pages_dict.set("Count", Object::Integer(count + 1));

    let page_obj = doc.get_object_mut(new_page_id).map_err(|e| format!("{:?}", e))?;
    let page_dict = page_obj.as_dict_mut().map_err(|e| format!("{:?}", e))?;
    page_dict.set("Parent", Object::Reference(pages_id));

    Ok(())
}

/// Stamps all fields from a layout page definition onto `page_id`
fn stamp_fields_on_page(
    doc: &mut Document,
    page_id: ObjectId,
    fields: &[Value],
    data: &Value,
    stamping_ctx: &StampingContext,
    image_counter: &mut usize,
) -> Result<(), String> {
    let (page_w, page_h) = get_page_dimensions(doc, page_id);
    let mut page_stream_bytes = Vec::new();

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

        let (x0, y0, x1, y1) = pct_to_pdf_rect_sized(left, top, width, height, page_w, page_h);

        let field_type = field.get("type").and_then(|v| v.as_str()).unwrap_or("text");
        let binding = field.get("binding").and_then(|v| v.as_str()).unwrap_or("");
        let field_id = field.get("id").and_then(|v| v.as_str()).unwrap_or("");

        let val = resolve_field_value(data, binding, field_id);

        if field_type == "image" {
            if !val.trim().is_empty() {
                *image_counter += 1;
                if let Ok((img_id, res_name, img_w, img_h)) =
                    embed_image_xobject(doc, &val, *image_counter, false)
                {
                    let _ = inject_xobject_into_page(doc, page_id, &res_name, img_id);
                    let draw_bytes = create_image_draw_stream(
                        &res_name, x0, y0, x1, y1, img_w, img_h, true,
                    );
                    page_stream_bytes.extend(draw_bytes);
                }
            }
            continue;
        }

        if field_type == "checkbox" {
            let lowered = val.trim().to_lowercase();
            let is_checked = matches!(lowered.as_str(), "true" | "1" | "نعم" | "yes");
            if is_checked {
                let check_bytes = create_check_stream(x0, y0, x1, y1, stamping_ctx);
                page_stream_bytes.extend(check_bytes);
            }
            continue;
        }

        let text_val = val.trim();
        if text_val.is_empty() {
            continue;
        }

        let style = field.get("style");
        let is_bold = style
            .and_then(|s| s.get("isBold").or_else(|| s.get("bold")))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let align_str = style
            .and_then(|s| s.get("textAlign"))
            .and_then(|v| v.as_str())
            .unwrap_or("right");
        let align: u8 = match align_str {
            "center" => 1,
            "left" => 0,
            _ => 2,
        };

        let pref_fs = style
            .and_then(|s| s.get("fontSize"))
            .and_then(|v| v.as_f64())
            .map(|f| (f as f32) * 0.726);

        let is_multiline = field_type == "textarea"
            || (height > 4.5 && (text_val.chars().count() > 40 || text_val.contains('\n')));

        if is_multiline {
            let fs = pref_fs.filter(|&f| f > 0.0).unwrap_or(9.5);
            let text_bytes = create_multiline_text_stream(
                text_val,
                x0,
                y0,
                x1,
                y1,
                is_bold,
                fs,
                align,
                stamping_ctx,
            );
            page_stream_bytes.extend(text_bytes);
        } else {
            let max_fs = pref_fs.filter(|&f| f > 0.0).unwrap_or(20.0);
            let text_bytes = create_text_stream(
                text_val,
                x0,
                y0,
                x1,
                y1,
                is_bold,
                max_fs,
                align,
                stamping_ctx,
            );
            page_stream_bytes.extend(text_bytes);
        }
    }

    if !page_stream_bytes.is_empty() {
        wrap_and_append_content_to_page(doc, page_id, page_stream_bytes)?;
    }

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

    // Merge top-level ID image fields from params if present
    if let Some(obj) = data_owned.as_object_mut() {
        for key in [
            "husband_id_image",
            "husband_id_back_image",
            "wife_id_image",
            "wife_id_back_image",
        ] {
            if !obj.contains_key(key)
                || obj
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(|s| s.is_empty())
                    .unwrap_or(true)
            {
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

    // Use provided layout if it has page definitions ("1".."6" or "pages"), otherwise use embedded default layout
    let active_layout: &Value = params
        .get("layout")
        .filter(|l| !l.is_null() && layout_has_any_pages(l))
        .unwrap_or(default_layout_val);

    let output_path_opt = params
        .get("output_path")
        .or_else(|| root_val.get("output_path"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty());

    // 1. Locate and load base template PDF directly from memory cache (0ms I/O)
    let template_bytes = get_template_bytes()?;
    let mut doc = Document::load_mem(template_bytes)
        .map_err(|e| format!("فشل تحميل ملف قالب الـ PDF الأصلي من الذاكرة: {:?}", e))?;

    // 2. Complete PDF Flattening: Strip all interactive AcroForm fields, widgets & annotations
    flatten_and_strip_forms(&mut doc);

    // 3. Parse embedded TrueType faces for HarfBuzz shaping
    let regular_face = Face::from_slice(REGULAR_FONT_BYTES, 0)
        .ok_or_else(|| "فشل قراءة خط IBM Plex Sans Regular".to_string())?;
    let bold_face = Face::from_slice(BOLD_FONT_BYTES, 0)
        .ok_or_else(|| "فشل قراءة خط IBM Plex Sans Bold".to_string())?;

    // 4. Embed TrueType fonts as Type0 in the PDF Document
    let regular_font_info = embed_truetype_font(&mut doc, REGULAR_FONT_BYTES, "F_Regular")?;
    let bold_font_info = embed_truetype_font(&mut doc, BOLD_FONT_BYTES, "F_Bold")?;

    let stamping_ctx = StampingContext {
        regular_face: &regular_face,
        bold_face: &bold_face,
        regular_font_name: "F_Regular",
        bold_font_name: "F_Bold",
    };

    // 5. Snapshot clean Page 6 dictionary BEFORE stamping (so duplicated_ledger clones a pristine Page 6!)
    let page_numbers = doc.get_pages();
    let clean_page6_dict = page_numbers
        .get(&6)
        .and_then(|&p6_id| doc.get_object(p6_id).ok())
        .and_then(|o| o.as_dict().ok())
        .cloned();

    let mut image_counter = 0usize;

    // 6. Populate pages 1 to 6 using layout fields
    for page_num in 1..=6u32 {
        let Some(&page_id) = page_numbers.get(&page_num) else {
            continue;
        };
        ensure_page_resources(
            &mut doc,
            page_id,
            regular_font_info.font_object_id,
            bold_font_info.font_object_id,
        )?;

        if let Some(fields) = extract_page_fields(active_layout, page_num) {
            stamp_fields_on_page(
                &mut doc,
                page_id,
                fields,
                data,
                &stamping_ctx,
                &mut image_counter,
            )?;
        }
    }

    // 7. Handle Extra Pages (Duplicated Ledger, ID Cards, Birth Certificates)
    if let Some(extra_pages) = data.get("extra_pages").and_then(|ep| ep.as_array()) {
        let church_name = data
            .pointer("/page1/church_name")
            .or_else(|| data.pointer("/Page1/churchName"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let study_id = data
            .pointer("/page1/church_study_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let family_head = data
            .pointer("/page6/family_head")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| get_head_of_household_name(data));

        for ep in extra_pages {
            let ep_type = ep.get("type").and_then(|v| v.as_str()).unwrap_or("");

            if ep_type == "duplicated_ledger" {
                if let Some(mut p6_dict) = clean_page6_dict.clone() {
                    p6_dict.remove(b"Annots");
                    let new_page_id = doc.add_object(Object::Dictionary(p6_dict));
                    let _ = append_page_to_catalog(&mut doc, new_page_id);
                    let _ = ensure_page_resources(
                        &mut doc,
                        new_page_id,
                        regular_font_info.font_object_id,
                        bold_font_info.font_object_id,
                    );

                    // Build synthetic_data with page6 replaced by ep.page6Data + synced IDs & head
                    let mut synthetic = data.clone();
                    let mut merged_p6 = ep
                        .get("page6Data")
                        .cloned()
                        .or_else(|| data.get("page6").cloned())
                        .unwrap_or_else(|| serde_json::json!({}));

                    if let Some(p6_obj) = merged_p6.as_object_mut() {
                        let fill_if_missing =
                            |obj: &mut serde_json::Map<String, Value>, k: &str, fallback: &str| {
                                let is_empty = obj
                                    .get(k)
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.trim().is_empty())
                                    .unwrap_or(true);
                                if is_empty && !fallback.is_empty() {
                                    obj.insert(k.to_string(), Value::String(fallback.to_string()));
                                }
                            };
                        fill_if_missing(p6_obj, "church_records_id", study_id);
                        fill_if_missing(
                            p6_obj,
                            "cathedral_care_id",
                            data.pointer("/page1/cathedral_care_id")
                                .and_then(|v| v.as_str())
                                .unwrap_or(""),
                        );
                        fill_if_missing(
                            p6_obj,
                            "church_membership_id",
                            data.pointer("/page1/church_membership_id")
                                .and_then(|v| v.as_str())
                                .unwrap_or(""),
                        );
                        fill_if_missing(p6_obj, "family_head", &family_head);
                    }

                    if let Some(syn_obj) = synthetic.as_object_mut() {
                        syn_obj.insert("page6".to_string(), merged_p6);
                    }

                    if let Some(p6_fields) = extract_page_fields(active_layout, 6) {
                        let _ = stamp_fields_on_page(
                            &mut doc,
                            new_page_id,
                            p6_fields,
                            &synthetic,
                            &stamping_ctx,
                            &mut image_counter,
                        );
                    }
                }
            } else if ep_type == "id_cards" || ep_type == "birth_certs" {
                let is_landscape = ep_type == "birth_certs";
                let page_w: f32 = if is_landscape { A4_HEIGHT_PT } else { A4_WIDTH_PT };
                let page_h: f32 = if is_landscape { A4_WIDTH_PT } else { A4_HEIGHT_PT };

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

                let mut stream_bytes = Vec::new();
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
                let box_w =
                    (page_w - 2.0 * margin_x - (cols as f32 - 1.0) * gap_x) / cols as f32;
                let box_h = (page_h - margin_top - bottom_margin - (rows as f32 - 1.0) * gap_y)
                    / rows as f32;

                for slot in 0..slots {
                    let row = slot / cols;
                    let col = slot % cols;
                    let x0 = if col == 0 {
                        page_w - margin_x - box_w
                    } else {
                        margin_x
                    };
                    let top_from_top = margin_top + (row as f32) * (box_h + gap_y);
                    let y1 = page_h - top_from_top;
                    let y0 = y1 - box_h;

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
                        if let Ok((img_id, res_name, img_w, img_h)) =
                            embed_image_xobject(&mut doc, img_str, image_counter, is_landscape)
                        {
                            let _ =
                                inject_xobject_into_page(&mut doc, new_page_id, &res_name, img_id);
                            let draw_bytes = create_image_draw_stream(
                                &res_name,
                                x0 + 4.0,
                                y0 + 4.0,
                                x0 + box_w - 4.0,
                                y1 - 18.0,
                                img_w,
                                img_h,
                                false,
                            );
                            stream_bytes.extend(draw_bytes);
                        }
                    }
                }

                if !stream_bytes.is_empty() {
                    let _ = wrap_and_append_content_to_page(&mut doc, new_page_id, stream_bytes);
                }
            }
        }
    }

    // 8. Output result to destination path or unique temp path (thread-safe for Rayon parallel batch)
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
/// with automatic duplex padding (adds a blank white A4 page to odd-page-count cases).
pub fn merge_pdfs_native(input_paths: &[String], output_path: &str) -> Result<String, String> {
    if input_paths.is_empty() {
        return Err("قائمة ملفات الـ PDF المراد دمجها فارغة.".to_string());
    }

    let start_time = Instant::now();
    let mut documents = Vec::new();

    for p in input_paths {
        let mut doc =
            Document::load(p).map_err(|e| format!("فشل قراءة ملف الـ PDF '{}': {:?}", p, e))?;
        // Duplex padding: if case has odd page count, append a blank white A4 page
        if doc.get_pages().len() % 2 != 0 {
            let blank_page = dictionary! {
                "Type" => "Page",
                "MediaBox" => Object::Array(vec![
                    Object::Real(0.0),
                    Object::Real(0.0),
                    Object::Real(A4_WIDTH_PT),
                    Object::Real(A4_HEIGHT_PT),
                ]),
                "Resources" => Object::Dictionary(lopdf::Dictionary::new()),
            };
            let blank_id = doc.add_object(Object::Dictionary(blank_page));
            let _ = append_page_to_catalog(&mut doc, blank_id);
        }
        documents.push(doc);
    }

    let mut max_id = 1;
    let mut documents_pages: Vec<(ObjectId, Object)> = Vec::new();
    let mut documents_objects = BTreeMap::new();
    let mut document = Document::with_version("1.5");

    for mut doc in documents {
        doc.renumber_objects_with(max_id);
        max_id = doc.max_id + 1;

        for (_, object_id) in doc.get_pages() {
            if let Ok(obj) = doc.get_object(object_id) {
                documents_pages.push((object_id, obj.to_owned()));
            }
        }
        documents_objects.extend(doc.objects);
    }

    let mut catalog_object: Option<(ObjectId, Object)> = None;
    let mut pages_object: Option<(ObjectId, Object)> = None;

    for (object_id, object) in documents_objects.iter() {
        match object.type_name().unwrap_or("") {
            "Catalog" => {
                if catalog_object.is_none() {
                    catalog_object = Some((*object_id, object.clone()));
                }
            }
            "Pages" => {
                if pages_object.is_none() {
                    pages_object = Some((*object_id, object.clone()));
                }
            }
            "Page" | "Outlines" | "Outline" => {}
            _ => {
                document.objects.insert(*object_id, object.clone());
            }
        }
    }

    let pages_object =
        pages_object.ok_or_else(|| "لم يتم العثور على كائن الصفحات الرئيسي Pages.".to_string())?;
    let catalog_object = catalog_object
        .ok_or_else(|| "لم يتم العثور على كائن الفهرس الرئيسي Catalog.".to_string())?;

    let mut kids = Vec::with_capacity(documents_pages.len());
    for (object_id, object) in &documents_pages {
        if let Ok(dictionary) = object.as_dict() {
            let mut dictionary = dictionary.clone();
            dictionary.set("Parent", pages_object.0);
            document
                .objects
                .insert(*object_id, Object::Dictionary(dictionary));
            kids.push(Object::Reference(*object_id));
        }
    }

    let total_pages = kids.len();
    if let Ok(dictionary) = pages_object.1.as_dict() {
        let mut dictionary = dictionary.clone();
        dictionary.set("Count", total_pages as u32);
        dictionary.set("Kids", kids);
        document
            .objects
            .insert(pages_object.0, Object::Dictionary(dictionary));
    }

    if let Ok(dictionary) = catalog_object.1.as_dict() {
        let mut dictionary = dictionary.clone();
        dictionary.set("Pages", pages_object.0);
        dictionary.remove(b"Outlines");
        dictionary.remove(b"AcroForm");
        document
            .objects
            .insert(catalog_object.0, Object::Dictionary(dictionary));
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

    document
        .save(&out_path)
        .map_err(|e| format!("فشل حفظ ملف الـ PDF المدمج: {:?}", e))?;

    let file_size = fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    let elapsed = start_time.elapsed();

    Ok(serde_json::json!({
        "status": "success",
        "merged_file_path": out_path.to_string_lossy(),
        "file_path": out_path.to_string_lossy(),
        "total_pages": total_pages,
        "file_size_bytes": file_size,
        "elapsed_ms": elapsed.as_millis(),
        "input_files_count": input_paths.len(),
    })
    .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_generate_pdf_native_with_real_default_layout_and_flattening() {
        // 1x1 red PNG as base64 to verify image XObject embedding
        let tiny_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

        let test_payload = serde_json::json!({
            "data": {
                "husband_id_image": tiny_png,
                "page1": {
                    "church_name": "كنيسة الشهيد أبي سيفين بالقلج",
                    "study_date": "2026/12/02",
                    "church_study_id": "23123",
                    "cathedral_care_id": "67890",
                    "church_membership_id": "999"
                },
                "page2": {
                    "husband": {
                        "name": "أمين علي إبراهيم",
                        "national_id": "28504121401235",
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
                        "base_salary": "5000",
                        "total_income": "7000 ج.م"
                    }
                },
                "extra_pages": [
                    {
                        "type": "duplicated_ledger",
                        "page6Data": {
                            "from_date": "2026/01/01",
                            "to_date": "2026/12/31",
                            "aid_rows": [{ "date": "2026/02/01", "amount": "500", "notes": "مساعدة شهرية" }]
                        }
                    },
                    {
                        "type": "id_cards",
                        "images": [tiny_png],
                        "labels": ["بطاقة الزوج (الوجه)"]
                    },
                    {
                        "type": "birth_certs",
                        "images": [tiny_png],
                        "labels": ["شهادة ميلاد الابن"]
                    }
                ]
            }
        });

        let result_str = generate_pdf_native(&test_payload.to_string())
            .expect("Native Rust PDF Generation Failed");

        let result_json: serde_json::Value = serde_json::from_str(&result_str).unwrap();
        assert_eq!(result_json["status"], "success");
        assert_eq!(result_json["pages"], 9, "6 base pages + 3 extra pages");

        let file_path = result_json["file_path"].as_str().unwrap();
        let file_size = result_json["file_size_bytes"].as_u64().unwrap();
        assert!(file_size > 100_000, "PDF size must be valid");

        // Reload generated PDF and verify:
        // 1) AcroForm removed from Catalog
        // 2) Annots removed from every page
        // 3) Stamped text & image XObjects actually exist!
        let out_doc = Document::load(file_path).expect("Generated PDF must reload cleanly");
        assert!(
            out_doc.catalog().unwrap().get(b"AcroForm").is_err(),
            "AcroForm must be stripped"
        );
        for (_, pid) in out_doc.get_pages() {
            let pdict = out_doc.get_object(pid).unwrap().as_dict().unwrap();
            assert!(
                pdict.get(b"Annots").is_err(),
                "Page Annots/Widgets must be stripped"
            );
        }

        let raw_bytes = std::fs::read(file_path).unwrap();
        let raw_str = String::from_utf8_lossy(&raw_bytes);
        assert!(raw_str.contains("/F_Regular") || raw_str.contains("/F_Bold"), "Fonts must be referenced in stamped streams");
        assert!(raw_str.contains("/CC_Img_1 Do"), "Embedded ID card image must be drawn on Page 1");

        if let Ok(keep_path) = std::env::var("KEEP_VISUAL_PDF") {
            let _ = std::fs::copy(file_path, keep_path);
        }
        let _ = std::fs::remove_file(file_path);
    }

    #[test]
    fn test_merge_pdfs_native() {
        let test_payload = serde_json::json!({
            "data": { "page1": { "church_study_id": "1" } }
        });

        let pdf1 = generate_pdf_native(&test_payload.to_string()).unwrap();
        let pdf2 = generate_pdf_native(&test_payload.to_string()).unwrap();
        let path1 = serde_json::from_str::<serde_json::Value>(&pdf1).unwrap()["file_path"]
            .as_str()
            .unwrap()
            .to_string();
        let path2 = serde_json::from_str::<serde_json::Value>(&pdf2).unwrap()["file_path"]
            .as_str()
            .unwrap()
            .to_string();

        let out_merged = std::env::temp_dir().join("test_merged_output.pdf");
        let res_str = merge_pdfs_native(&[path1.clone(), path2.clone()], &out_merged.to_string_lossy()).unwrap();
        let res: serde_json::Value = serde_json::from_str(&res_str).unwrap();
        assert_eq!(res["status"], "success");
        assert_eq!(res["total_pages"], 12);
        assert!(out_merged.exists());
        let _ = std::fs::remove_file(path1);
        let _ = std::fs::remove_file(path2);
        let _ = std::fs::remove_file(out_merged);
    }

    #[test]
    fn test_batch_export_native_parallel() {
        let test_payload1 = serde_json::json!({
            "data": { "page1": { "church_study_id": "101" } }
        })
        .to_string();

        let test_payload2 = serde_json::json!({
            "data": { "page1": { "church_study_id": "102" } }
        })
        .to_string();

        let out_merged = std::env::temp_dir().join("test_batch_parallel_output.pdf");
        let res_str = batch_export_native(
            &[test_payload1, test_payload2],
            Some(out_merged.to_string_lossy().to_string()),
        )
        .expect("Batch export parallel failed");

        let res: serde_json::Value = serde_json::from_str(&res_str).unwrap();
        assert_eq!(res["status"], "success");
        assert!(out_merged.exists());
        let _ = std::fs::remove_file(out_merged);
    }

    #[test]
    fn test_full_287_fields_all_pages_and_logic() {
        use base64::Engine;

        // Helper to create a crisp 320x200 colored JPEG data URL (simulating real ID/birth cert photos)
        let make_card_img = |r: u8, g: u8, b: u8, w: u32, h: u32| -> String {
            let mut img = image::RgbImage::new(w, h);
            for (x, y, px) in img.enumerate_pixels_mut() {
                let border = x < 8 || y < 8 || x >= w - 8 || y >= h - 8;
                if border {
                    *px = image::Rgb([30, 41, 59]);
                } else {
                    *px = image::Rgb([r, g, b]);
                }
            }
            let mut buf = Vec::new();
            let mut cur = std::io::Cursor::new(&mut buf);
            image::DynamicImage::ImageRgb8(img)
                .write_to(&mut cur, image::ImageFormat::Jpeg)
                .unwrap();
            format!(
                "data:image/jpeg;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&buf)
            )
        };

        let img_husband_front = make_card_img(219, 234, 254, 340, 210);
        let img_husband_back = make_card_img(191, 219, 254, 340, 210);
        let img_wife_front = make_card_img(254, 226, 226, 340, 210);
        let img_wife_back = make_card_img(254, 202, 202, 340, 210);
        let img_birth_cert = make_card_img(209, 250, 229, 400, 280); // landscape -> auto-rotated portrait

        let family_members: Vec<Value> = (0..8)
            .map(|i| {
                serde_json::json!({
                    "name": format!("الابن رقم {} مينا", i + 1),
                    "national_id": format!("3090101060201{}", (i + 1) % 10),
                    "social_status": if i % 2 == 0 { "أعزب" } else { "طالبة" },
                    "education_job": format!("الصف {} الابتدائي", i + 1),
                    "income": if i == 0 { "600" } else { "0" },
                    "confession_father": "أبونا بولس"
                })
            })
            .collect();

        let other_persons: Vec<Value> = (1..=4)
            .map(|i| {
                serde_json::json!({
                    "id": i,
                    "name": format!("مقيم {} جرجس", i),
                    "national_id": format!("2600505140123{}", i),
                    "kinship": "والدة الزوج",
                    "social_status": "أرملة",
                    "education_job": "لا تعمل",
                    "income": if i == 1 { "400" } else { "0" },
                    "confession_father": "أبونا مرقس"
                })
            })
            .collect();

        let church_aid: Vec<Value> = (0..8)
            .map(|i| {
                serde_json::json!({
                    "church_name": format!("كنيسة خدمة {}", i + 1),
                    "value": "250",
                    "purpose": "مساعدة شهرية وعلاج"
                })
            })
            .collect();

        let aid_ledger: Vec<Value> = (0..20)
            .map(|i| {
                serde_json::json!({
                    "aid_type": format!("مساعدة شهر {}", (i % 12) + 1),
                    "amount": "500 ج.م",
                    "entity": "لجنة إخوة الرب",
                    "date": format!("2026/{:02}/15", (i % 12) + 1)
                })
            })
            .collect();

        let full_case = serde_json::json!({
            "husband_id_image": img_husband_front,
            "husband_id_back_image": img_husband_back,
            "wife_id_image": img_wife_front,
            "wife_id_back_image": img_wife_back,
            "page1": {
                "church_study_id": "2026-784",
                "church_name": "كنيسة الشهيد العظيم أبي سيفين بالقلج",
                "study_date": "2026/12/02",
                "area": "القلج - الخانكة",
                "responsible_priest": "القمص يوحنا فوزي",
                "cathedral_care_id": "CAT-9081",
                "church_membership_id": "MEM-4420"
            },
            "page2": {
                "husband": {
                    "name": "مينا سامي إبراهيم",
                    "nickname": "أبو يوسف",
                    "national_id": "28504121401235",
                    "job": "عامل يومية",
                    "salary": "2500",
                    "phone": "01223456789",
                    "confession_father": "أبونا بولس",
                    "insurance_no": "INS-5510",
                    "status": "present"
                },
                "wife": {
                    "name": "مريم سمير جورج",
                    "nickname": "أم يوسف",
                    "national_id": "29005101401222",
                    "job": "ربة منزل",
                    "salary": "1000",
                    "phone": "01009876543",
                    "confession_father": "أبونا بولس",
                    "insurance_no": "INS-5511",
                    "status": "present"
                },
                "address": {
                    "building_no": "14",
                    "street": "شارع الكنيسة الرئيسي",
                    "area": "القلج",
                    "governorate": "القليوبية",
                    "landmark": "بجوار مدرسة النهضة",
                    "notes": "شقة غرفتين وصالة دور ثالث بدون مصعد"
                },
                "housing_type": "إيجار جديد",
                "gov_programs": {
                    "has_ration_card": "نعم",
                    "ration_members_count": "6",
                    "program_1": "تكافل وكرامة",
                    "program_2": "معاش تضامن"
                },
                "emergency_contacts": [
                    { "name": "يوسف مينا", "phone": "01211111111" },
                    { "name": "شنودة مينا", "phone": "01222222222" },
                    { "name": "مارينا مينا", "phone": "01233333333" },
                    { "name": "جرجس سامي", "phone": "01244444444" }
                ]
            },
            "page3": {
                "family_members": family_members,
                "other_persons": other_persons,
                "housing_description": "المنزل يحتاج إلى صيانة سقف وحمام، وتوجد رطوبة عالية في غرفة الأطفال، والأسرة ملتزمة بالكنيسة.",
                "family_members_notes": "جميع الأبناء منتظمون في مدارس الأحد والقداس الأسبوعي ويحتاجون دعم مصاريف دراسية.",
                "other_members_notes": "والدة الزوج تقيم معهم وتحتاج علاج ضغط وسكر شهري.",
                "medical_conditions": {
                    "diseases": "ضغط وسكر مزمن",
                    "mental_addiction": "لا يوجد",
                    "disability": "ضعف إبصار شديد",
                    "abandoned_parent": "لا يوجد",
                    "other_circumstances": "عملية جراحية قريبة",
                    "continuous_treatment": "نعم - علاج شهري مستمر",
                    "farfromhome": "لا",
                    "mfarfromhome": "لا"
                }
            },
            "page4": {
                "church_aid": church_aid,
                "church_aid_total_notes": "شامل شنطة بركة وعلاج",
                "income": {
                    "church_aid": "2000",
                    "medical_aid": "450",
                    "study_aid": "350"
                },
                "expenses": {
                    "living_basics": "3500",
                    "utilities": "650",
                    "phone": "200",
                    "rent": "1800",
                    "medical": "900",
                    "education": "750"
                }
            },
            "الدخل الشهري - تاكسي": "0",
            "الدخل الشهري - كشك": "500",
            "الدخل الشهري - محل": "0",
            "الدخل الشهري - تجارة": "300",
            "الدخل الشهري - فرشة": "0",
            "الدخل الشهري - تروسيكل": "0",
            "الدخل الشهري - انابيب بوتوجاز": "0",
            "الدخل الشهري - معاش": "700",
            "الدخل الشهري - مكنة خياطة وتطريز": "200",
            "الدخل الشهري - ثلاجة مشروبات": "0",
            "الدخل الشهري - تربية طيور": "150",
            "الدخل الشهري - مساعدات احد الافراد": "300",
            "page5": {
                "duration": "12 شهر (عام كامل)",
                "entry_reason": "أسرة كثيرة العدد مع دخل غير ثابت ووجود علاج مزمن مستمر لرب الأسرة ووالدته، يُوصى بالرعاية الشهرية والدعم الدراسي.",
                "approved_amount": "1500 ج.م شهرياً",
                "notes": "تمت الزيارة الميدانية يوم 2026/12/01 والتأكد من كافة المستندات الأصلية والبطاقات وشهادات الميلاد.",
                "committee_members": ["أ. مينا فوزي", "أ. مريم عادل", "أ. يوسف جرجس"]
            },
            "page6": {
                "from_date": "2026/01/01",
                "to_date": "2026/12/31",
                "aid_ledger": aid_ledger,
                "signatures": ["القمص يوحنا فوزي", "أ. مينا فوزي", "أ. مريم عادل"]
            },
            "extra_pages": [
                {
                    "type": "duplicated_ledger",
                    "page6Data": {
                        "from_date": "2027/01/01",
                        "to_date": "2027/12/31",
                        "aid_ledger": [
                            { "aid_type": "مساعدة يناير 2027", "amount": "1500 ج.م", "entity": "خدمة القلب المتسع", "date": "2027/01/05" },
                            { "aid_type": "مساعدة فبراير 2027", "amount": "1500 ج.م", "entity": "خدمة القلب المتسع", "date": "2027/02/05" }
                        ],
                        "signatures": ["القمص يوحنا فوزي", "أ. مينا فوزي", "أ. مريم عادل"]
                    }
                },
                {
                    "type": "id_cards",
                    "images": [
                        img_husband_front, img_husband_back,
                        img_wife_front, img_wife_back,
                        img_husband_front, img_husband_back,
                        img_wife_front, img_wife_back
                    ],
                    "labels": [
                        "بطاقة الزوج (الوجه)", "بطاقة الزوج (الظهر)",
                        "بطاقة الزوجة (الوجه)", "بطاقة الزوجة (الظهر)",
                        "بطاقة الابن 1 (الوجه)", "بطاقة الابن 1 (الظهر)",
                        "بطاقة الوالدة (الوجه)", "بطاقة الوالدة (الظهر)"
                    ]
                },
                {
                    "type": "birth_certs",
                    "images": [img_birth_cert, img_birth_cert],
                    "labels": ["شهادة ميلاد الابن 1 (كود 06 - 6 أكتوبر)", "شهادة ميلاد الابن 2"]
                }
            ]
        });

        // 1. Assert ALL 287 fields in default document_layout.json resolve to non-empty values!
        let default_layout: Value = serde_json::from_str(DEFAULT_LAYOUT_JSON).unwrap();
        let mut total_fields_checked = 0usize;
        let mut empty_fields = Vec::new();
        for p in 1..=6u32 {
            let fields = extract_page_fields(&default_layout, p).unwrap();
            for f in fields {
                total_fields_checked += 1;
                let binding = f.get("binding").and_then(|v| v.as_str()).unwrap_or("");
                let fid = f.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let val = resolve_field_value(&full_case, binding, fid);
                if val.trim().is_empty() {
                    empty_fields.push(format!("P{}:{}:{}", p, fid, binding));
                }
            }
        }
        assert_eq!(total_fields_checked, 287, "Expected all 287 layout fields");
        assert!(
            empty_fields.is_empty(),
            "Some layout fields failed to resolve: {:?}",
            empty_fields
        );

        // 2. Assert computed Page 4 math matches exact business rules:
        // church_aid = 8 * 250 = 2000
        assert_eq!(resolve_field_value(&full_case, "page4.total_church_aid", ""), "2000");
        // base_salary = 2500 + 1000 = 3500
        assert_eq!(resolve_field_value(&full_case, "page4.income.base_salary", ""), "3500");
        // side_project = 500 + 300 + 700 + 200 + 150 = 1850
        assert_eq!(resolve_field_value(&full_case, "page4.income.side_project", ""), "1850");
        // relatives_aid = 300 + 600 (child) + 400 (resident) = 1300
        assert_eq!(resolve_field_value(&full_case, "page4.income.relatives_aid", ""), "1300");
        // total_income = 2000 + 450 + 350 + 3500 + 1850 + 1300 = 9450 ج.م
        assert_eq!(resolve_field_value(&full_case, "page4.income.total_income", ""), "9450 ج.م");
        // total_expenses = 3500 + 650 + 200 + 1800 + 900 + 750 = 7800 ج.م
        assert_eq!(resolve_field_value(&full_case, "page4.expenses.total_expenses", ""), "7800 ج.م");

        // 3. Assert deceased husband business logic
        let mut deceased_case = full_case.clone();
        deceased_case["page2"]["husband"]["status"] = Value::String("deceased".to_string());
        assert_eq!(
            resolve_field_value(&deceased_case, "page2.husband.name", ""),
            "مينا سامي إبراهيم (متوفي)"
        );
        assert_eq!(
            resolve_field_value(&deceased_case, "page6.family_head", ""),
            "مريم سمير جورج"
        );

        // 4. Generate full 9-page PDF
        let payload = serde_json::json!({ "data": full_case }).to_string();
        let res_str = generate_pdf_native(&payload).expect("Full 287-field PDF generation failed");
        let res: Value = serde_json::from_str(&res_str).unwrap();
        assert_eq!(res["status"], "success");
        assert_eq!(res["pages"], 9);

        let pdf_path = res["file_path"].as_str().unwrap();
        println!(
            "=== FULL 287-FIELD 9-PAGE PDF: {} ms, {} bytes ===",
            res["elapsed_ms"], res["file_size_bytes"]
        );

        if let Ok(keep_path) = std::env::var("KEEP_FULL_AUDIT_PDF") {
            let _ = std::fs::copy(pdf_path, keep_path);
        }
        let _ = std::fs::remove_file(pdf_path);
    }
}
