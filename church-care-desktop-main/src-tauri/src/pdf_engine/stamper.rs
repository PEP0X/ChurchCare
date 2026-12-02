use std::fs;
use std::io::Cursor;
use std::path::Path;

use image::ImageDecoder;
use lopdf::{dictionary, Document, Object, ObjectId, Stream};
use rustybuzz::Face;

use crate::pdf_engine::typography::{
    calculate_text_width_pt, glyphs_to_pdf_hex, shape_text, ShapedGlyph,
};

fn format_positioned_glyphs(
    glyphs: &[ShapedGlyph],
    font_name: &str,
    fontsize: f32,
    start_x: f32,
    start_y: f32,
) -> String {
    let has_offsets = glyphs
        .iter()
        .any(|g| g.x_offset.abs() > 0.01 || g.y_offset.abs() > 0.01);
    if !has_offsets {
        let hex = glyphs_to_pdf_hex(glyphs);
        return format!(
            "q\n0.1 0.1 0.1 rg\nBT\n/{} {:.2} Tf\n{:.2} {:.2} Td\n{} Tj\nET\nQ\n",
            font_name, fontsize, start_x, start_y, hex
        );
    }
    let mut s = format!(
        "q\n0.1 0.1 0.1 rg\nBT\n/{} {:.2} Tf\n",
        font_name, fontsize
    );
    let mut pen_x = start_x;
    let mut pen_y = start_y;
    for g in glyphs {
        let gx = pen_x + g.x_offset;
        let gy = pen_y + g.y_offset;
        s.push_str(&format!(
            "1 0 0 1 {:.2} {:.2} Tm <{:04X}> Tj\n",
            gx, gy, g.glyph_id
        ));
        pen_x += g.x_advance;
        pen_y += g.y_advance;
    }
    s.push_str("ET\nQ\n");
    s
}

pub const A4_WIDTH_PT: f32 = 595.28;
pub const A4_HEIGHT_PT: f32 = 841.89;

pub struct StampingContext<'a> {
    pub regular_face: &'a Face<'a>,
    pub bold_face: &'a Face<'a>,
    pub regular_font_name: &'static str,
    pub bold_font_name: &'static str,
}

/// Converts top-left percentage coordinates to PDF bottom-left points for a specific page size
pub fn pct_to_pdf_rect_sized(
    left: f32,
    top: f32,
    width: f32,
    height: f32,
    page_w: f32,
    page_h: f32,
) -> (f32, f32, f32, f32) {
    let x0 = (left / 100.0) * page_w;
    let x1 = ((left + width) / 100.0) * page_w;
    let y0 = (1.0 - (top + height) / 100.0) * page_h;
    let y1 = (1.0 - top / 100.0) * page_h;
    (x0, y0, x1, y1)
}

/// Converts top-left percentage coordinates to standard A4 PDF bottom-left points
pub fn pct_to_pdf_rect(left: f32, top: f32, width: f32, height: f32) -> (f32, f32, f32, f32) {
    pct_to_pdf_rect_sized(left, top, width, height, A4_WIDTH_PT, A4_HEIGHT_PT)
}

/// Generates PDF content stream bytes for rendering single-line shaped Arabic text within a bounding box
pub fn create_text_stream(
    text: &str,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    is_bold: bool,
    max_fontsize: f32,
    align: u8, // 0 = Left, 1 = Center, 2 = Right
    ctx: &StampingContext,
) -> Vec<u8> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let face = if is_bold { ctx.bold_face } else { ctx.regular_face };
    let font_name = if is_bold {
        ctx.bold_font_name
    } else {
        ctx.regular_font_name
    };

    let box_w = (x1 - x0).abs();
    let box_h = (y1 - y0).abs();

    // Auto-fit vertical font size based on box height (mirrors engine.py draw_arabic_text_in_rect)
    let mut fontsize = if max_fontsize > 0.0 {
        max_fontsize
    } else {
        20.0
    };
    let max_vert = (box_h * 0.68).max(6.5);
    fontsize = fontsize.min(max_vert);

    let mut glyphs = shape_text(trimmed, face, fontsize);
    let mut text_w = calculate_text_width_pt(&glyphs);

    // Horizontal shrink-to-fit if text overflows box width
    let avail_w = (box_w - 6.0).max(10.0);
    if text_w > avail_w && text_w > 0.0 {
        let ratio = avail_w / text_w;
        fontsize = (fontsize * ratio).max(6.5);
        glyphs = shape_text(trimmed, face, fontsize);
        text_w = calculate_text_width_pt(&glyphs);
    }

    if glyphs.is_empty() {
        return Vec::new();
    }

    // Alignment
    let baseline_x = match align {
        1 => x0 + ((box_w - text_w) / 2.0).max(0.0), // Center
        0 => x0 + 3.0,                               // Left
        _ => (x1 - 3.0 - text_w).max(x0),            // Right (Arabic default)
    };

    // Optical vertical centering in PDF bottom-up coordinates:
    // IBM Plex Arabic ascender ~1.025, descender ~-0.4 => baseline sits ~0.3125*fs below vertical center
    let mid_y = (y0 + y1) / 2.0;
    let baseline_y = (mid_y - 0.3125 * fontsize).max(y0 + 1.0);

    format_positioned_glyphs(&glyphs, font_name, fontsize, baseline_x, baseline_y).into_bytes()
}

/// Generates PDF content stream bytes for multi-line word-wrapped Arabic text inside a textarea/box
pub fn create_multiline_text_stream(
    text: &str,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    is_bold: bool,
    initial_fontsize: f32,
    align: u8,
    ctx: &StampingContext,
) -> Vec<u8> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let face = if is_bold { ctx.bold_face } else { ctx.regular_face };
    let font_name = if is_bold {
        ctx.bold_font_name
    } else {
        ctx.regular_font_name
    };

    let box_w = (x1 - x0).abs();
    let box_h = (y1 - y0).abs();
    let avail_w = (box_w - 6.0).max(12.0);
    let line_height_factor = 1.38_f32;

    let wrap_lines = |fs: f32| -> Vec<String> {
        let mut lines = Vec::new();
        for para in trimmed.split('\n') {
            let words: Vec<&str> = para.split_whitespace().collect();
            if words.is_empty() {
                lines.push(String::new());
                continue;
            }
            let mut curr: Vec<&str> = Vec::new();
            for w in words {
                let mut candidate = curr.clone();
                candidate.push(w);
                let test_str = candidate.join(" ");
                let test_w = calculate_text_width_pt(&shape_text(&test_str, face, fs));
                if test_w > avail_w && !curr.is_empty() {
                    lines.push(curr.join(" "));
                    curr = vec![w];
                } else {
                    curr.push(w);
                }
            }
            if !curr.is_empty() {
                lines.push(curr.join(" "));
            }
        }
        lines
    };

    let mut fontsize = if initial_fontsize > 0.0 {
        initial_fontsize
    } else {
        9.5
    };
    let mut lines = wrap_lines(fontsize);
    let mut line_h = fontsize * line_height_factor;
    let total_h = lines.len() as f32 * line_h;

    // Auto-shrink font size once if wrapped lines exceed box height
    if total_h > (box_h - 4.0) && fontsize > 7.0 && total_h > 0.0 {
        fontsize = (fontsize * ((box_h - 4.0) / total_h)).clamp(6.8, fontsize);
        lines = wrap_lines(fontsize);
        line_h = fontsize * line_height_factor;
    }

    let mut out = Vec::new();
    // Top-down inside PDF bottom-up coordinates: start near y1
    let mut current_y = y1 - line_h + 1.5;

    for line in lines {
        if current_y < y0 + 1.0 {
            break;
        }
        if !line.trim().is_empty() {
            let glyphs = shape_text(&line, face, fontsize);
            if !glyphs.is_empty() {
                let text_w = calculate_text_width_pt(&glyphs);
                let baseline_x = match align {
                    1 => x0 + ((box_w - text_w) / 2.0).max(0.0),
                    0 => x0 + 3.0,
                    _ => (x1 - 3.0 - text_w).max(x0),
                };
                let cmd = format_positioned_glyphs(&glyphs, font_name, fontsize, baseline_x, current_y);
                out.extend_from_slice(cmd.as_bytes());
            }
        }
        current_y -= line_h;
    }

    out
}

/// Generates a crisp vector checkmark inside the checkbox rect (font-independent, never .notdef)
pub fn create_check_stream(x0: f32, y0: f32, x1: f32, y1: f32, _ctx: &StampingContext) -> Vec<u8> {
    let w = (x1 - x0).abs();
    let h = (y1 - y0).abs();
    let side = w.min(h).clamp(6.0, 14.0);
    let cx = (x0 + x1) / 2.0;
    let cy = (y0 + y1) / 2.0;

    // 3 vertices of a clean checkmark centered at (cx, cy)
    let p1x = cx - side * 0.36;
    let p1y = cy - side * 0.02;
    let p2x = cx - side * 0.10;
    let p2y = cy - side * 0.32;
    let p3x = cx + side * 0.38;
    let p3y = cy + side * 0.34;
    let stroke_w = (side * 0.18).clamp(1.2, 2.4);

    format!(
        "q\n0.08 0.08 0.08 RG\n{:.2} w\n1 J\n1 j\n{:.2} {:.2} m\n{:.2} {:.2} l\n{:.2} {:.2} l\nS\nQ\n",
        stroke_w, p1x, p1y, p2x, p2y, p3x, p3y
    )
    .into_bytes()
}

/// Embeds an image (from local file path or base64 data URI) as a clean DeviceRGB JPEG XObject.
/// Returns (ObjectId, resource_name, pixel_width, pixel_height).
pub fn embed_image_xobject(
    doc: &mut Document,
    image_input: &str,
    img_index: usize,
    force_portrait: bool,
) -> Result<(ObjectId, String, u32, u32), String> {
    use base64::Engine;

    let trimmed = image_input.trim();
    if trimmed.is_empty() {
        return Err("Empty image input".to_string());
    }

    // 1. Load bytes from filesystem path or Base64 data URI
    let raw_bytes = if !trimmed.starts_with("data:") && Path::new(trimmed).exists() {
        fs::read(trimmed).map_err(|e| format!("Failed to read image file: {}", e))?
    } else {
        let b64_clean = if let Some(idx) = trimmed.find("base64,") {
            &trimmed[idx + 7..]
        } else {
            trimmed
        };
        // Strip any whitespace/newlines inside base64 payload
        let compact: String = b64_clean.chars().filter(|c| !c.is_whitespace()).collect();
        base64::engine::general_purpose::STANDARD
            .decode(&compact)
            .map_err(|e| format!("Base64 decode error: {}", e))?
    };

    // 2. Decode image, auto-apply smartphone EXIF orientation (iPhone/Android),
    // optionally rotate to portrait (for birth certificates), and normalize to RGB JPEG
    let mut dynamic_img = {
        let reader = image::ImageReader::new(Cursor::new(&raw_bytes))
            .with_guessed_format()
            .map_err(|e| format!("Failed to guess image format: {}", e))?;
        let mut decoder = reader
            .into_decoder()
            .map_err(|e| format!("Failed to decode image header: {}", e))?;
        let orientation = decoder
            .orientation()
            .unwrap_or(image::metadata::Orientation::NoTransforms);
        let mut img = image::DynamicImage::from_decoder(decoder)
            .map_err(|e| format!("Failed to decode image pixels: {}", e))?;
        img.apply_orientation(orientation);
        img
    };

    if force_portrait && dynamic_img.width() > dynamic_img.height() {
        dynamic_img = dynamic_img.rotate90();
    }

    let rgb_img = dynamic_img.to_rgb8();
    let (width, height) = (rgb_img.width(), rgb_img.height());

    let mut jpeg_buf = Vec::new();
    let mut cursor = Cursor::new(&mut jpeg_buf);
    image::DynamicImage::ImageRgb8(rgb_img)
        .write_to(&mut cursor, image::ImageFormat::Jpeg)
        .map_err(|e| format!("Failed to encode image to JPEG: {}", e))?;

    let img_dict = dictionary! {
        "Type" => Object::Name(b"XObject".to_vec()),
        "Subtype" => Object::Name(b"Image".to_vec()),
        "Width" => Object::Integer(width as i64),
        "Height" => Object::Integer(height as i64),
        "ColorSpace" => Object::Name(b"DeviceRGB".to_vec()),
        "BitsPerComponent" => Object::Integer(8),
        "Filter" => Object::Name(b"DCTDecode".to_vec()),
        "Length" => Object::Integer(jpeg_buf.len() as i64),
    };

    let img_stream = Stream::new(img_dict, jpeg_buf);
    let img_id = doc.add_object(Object::Stream(img_stream));
    // Prefix with CC_Img_ so we NEVER collide with template XObjects like /Im1 (e.g. Diocese logo)
    let resource_name = format!("CC_Img_{}", img_index);

    Ok((img_id, resource_name, width, height))
}

/// Draws a white backing card + border and stamps the Image XObject centered with aspect ratio preserved
pub fn create_image_draw_stream(
    resource_name: &str,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    img_w: u32,
    img_h: u32,
    draw_backing: bool,
) -> Vec<u8> {
    let box_w = (x1 - x0).abs();
    let box_h = (y1 - y0).abs();
    if box_w <= 0.0 || box_h <= 0.0 {
        return Vec::new();
    }

    // Preserve aspect ratio (contain & center inside box)
    let (draw_w, draw_h) = if img_w > 0 && img_h > 0 {
        let img_aspect = img_w as f32 / img_h as f32;
        let box_aspect = box_w / box_h;
        if img_aspect > box_aspect {
            (box_w, box_w / img_aspect)
        } else {
            (box_h * img_aspect, box_h)
        }
    } else {
        (box_w, box_h)
    };

    let dx = x0 + (box_w - draw_w) / 2.0;
    let dy = y0 + (box_h - draw_h) / 2.0;

    let mut s = String::new();
    if draw_backing {
        // Cover placeholder text underneath with clean white backing + subtle border
        s.push_str(&format!(
            "q\n1 1 1 rg\n0.85 0.85 0.85 RG\n0.5 w\n{:.2} {:.2} {:.2} {:.2} re\nB\nQ\n",
            x0, y0, box_w, box_h
        ));
    }
    s.push_str(&format!(
        "q\n{:.2} 0 0 {:.2} {:.2} {:.2} cm\n/{} Do\nQ\n",
        draw_w, draw_h, dx, dy, resource_name
    ));
    s.into_bytes()
}
