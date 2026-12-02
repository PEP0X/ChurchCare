mod security;
pub mod db;
pub mod pdf_engine;

fn ensure_licensed() -> Result<(), String> {
    let lic_status = security::licensing::check_local_license();
    if !lic_status.is_licensed {
        return Err("تنبيه أمني: البرنامج غير مرخص أو تم التلاعب ببيانات الترخيص. يرجى تفعيل البرنامج أولاً.".to_string());
    }
    Ok(())
}

#[tauri::command]
fn get_device_hwid() -> String {
    security::hwid::get_hardware_id()
}

#[tauri::command]
fn check_license_status() -> security::licensing::LicenseStatus {
    security::licensing::check_local_license()
}

#[tauri::command]
async fn check_license_heartbeat() -> security::licensing::LicenseStatus {
    tauri::async_runtime::spawn_blocking(security::licensing::check_license_heartbeat)
        .await
        .unwrap_or_else(|_| security::licensing::check_local_license())
}

#[tauri::command]
async fn activate_license_online(serial: String) -> Result<security::licensing::LicenseStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        security::licensing::activate_license_online(&serial)
    })
    .await
    .map_err(|e| format!("خطأ في معالجة الاتصال: {}", e))?
}

#[tauri::command]
fn save_layout_file(json_content: String) -> Result<String, String> {
    ensure_licensed()?;

    use std::fs;
    use std::path::Path;

    let target_paths = [
        "src/config/document_layout.json",
        "engine/document_layout.json",
        "../src/config/document_layout.json",
        "../engine/document_layout.json",
    ];

    for path_str in target_paths {
        let p = Path::new(path_str);
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(p, &json_content);
    }

    Ok("تم حفظ ملف الإحداثيات بنجاح في جميع مسارات المشروع!".to_string())
}

#[tauri::command]
fn save_text_file(path: String, content: String) -> Result<String, String> {
    ensure_licensed()?;

    std::fs::write(&path, content).map_err(|e| format!("فشل حفظ الملف: {}", e))?;
    Ok(path)
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    ensure_licensed()?;

    std::fs::read_to_string(&path).map_err(|e| format!("فشل قراءة الملف: {}", e))
}

#[tauri::command]
fn open_file_native(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("مسار الملف فارغ".to_string());
    }
    if !std::path::Path::new(trimmed).exists() {
        return Err(format!("الملف غير موجود: {}", trimmed));
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("تعذر فتح الملف: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("تعذر فتح الملف: {}", e))?;
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("تعذر فتح الملف: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
fn read_image_data_url(path: String) -> Result<String, String> {
    ensure_licensed()?;

    use base64::Engine;
    let bytes = std::fs::read(&path).map_err(|e| format!("فشل قراءة ملف الصورة: {}", e))?;
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("jpeg")
        .to_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/jpeg",
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{};base64,{}", mime, b64))
}

// =========================================================================
// ⚡ 100% PURE RUST PDF ENGINE (Zero Python Sidecar, Multi-core Rayon)
// =========================================================================

#[tauri::command]
async fn generate_pdf_native(payload: String) -> Result<String, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || pdf_engine::generate_pdf_native(&payload))
        .await
        .map_err(|e| format!("خطأ في خيط محرك الطباعة: {}", e))?
}

#[tauri::command]
async fn generate_pdf_engine(payload: String) -> Result<String, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || pdf_engine::generate_pdf_native(&payload))
        .await
        .map_err(|e| format!("خطأ في خيط محرك الطباعة: {}", e))?
}

#[tauri::command]
async fn merge_pdfs_native(input_paths: Vec<String>, output_path: String) -> Result<String, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || {
        pdf_engine::merge_pdfs_native(&input_paths, &output_path)
    })
    .await
    .map_err(|e| format!("خطأ في خيط دمج ملفات PDF: {}", e))?
}

#[tauri::command]
fn scan_care_files_in_dir(dir_path: String) -> Result<Vec<String>, String> {
    ensure_licensed()?;
    pdf_engine::scan_care_files_in_dir(&dir_path)
}

#[tauri::command]
async fn batch_export_native(
    cases_payloads: Vec<String>,
    merged_file_path: Option<String>,
) -> Result<String, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || {
        pdf_engine::batch_export_native(&cases_payloads, merged_file_path)
    })
    .await
    .map_err(|e| format!("خطأ في خيط التصدير المجمّع: {}", e))?
}

// =========================================================================
// 🔐 ENCRYPTED LOCAL SQLITE VAULT (AES-256-GCM + Arabic FTS5 + NID Index)
// =========================================================================

#[tauri::command]
async fn db_upsert_case(record: db::CaseRecord) -> Result<db::CaseRecord, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || db::upsert_case(&record))
        .await
        .map_err(|e| format!("خطأ في حفظ الحالة: {}", e))?
}

#[tauri::command]
async fn db_list_cases(
    query: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<db::CaseRecord>, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || db::list_or_search_cases(query.as_deref(), limit))
        .await
        .map_err(|e| format!("خطأ في استرجاع الحالات: {}", e))?
}

#[tauri::command]
async fn db_toggle_pin(id: String) -> Result<bool, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || db::toggle_pin(&id))
        .await
        .map_err(|e| format!("خطأ في تحديث التثبيت: {}", e))?
}

#[tauri::command]
async fn db_delete_case(id: String) -> Result<bool, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || db::delete_case(&id))
        .await
        .map_err(|e| format!("خطأ في حذف الحالة: {}", e))?
}

#[tauri::command]
async fn db_check_duplicate_national_id(
    national_id: String,
    exclude_case_id: Option<String>,
) -> Result<Vec<db::DuplicateNationalIdMatch>, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || {
        db::check_duplicate_national_id(&national_id, exclude_case_id.as_deref())
    })
    .await
    .map_err(|e| format!("خطأ في فحص تكرار الرقم القومي: {}", e))?
}

#[tauri::command]
async fn db_get_vault_stats() -> Result<db::VaultStats, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(db::get_vault_stats)
        .await
        .map_err(|e| format!("خطأ في قراءة إحصائيات الخزينة: {}", e))?
}

#[tauri::command]
async fn db_export_encrypted_backup(dest_path: String) -> Result<usize, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || db::export_encrypted_backup(&dest_path))
        .await
        .map_err(|e| format!("خطأ في تصدير النسخة الاحتياطية: {}", e))?
}

#[tauri::command]
async fn db_import_encrypted_backup(src_path: String) -> Result<usize, String> {
    ensure_licensed()?;
    tauri::async_runtime::spawn_blocking(move || db::import_encrypted_backup(&src_path))
        .await
        .map_err(|e| format!("خطأ في استيراد النسخة الاحتياطية: {}", e))?
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            save_layout_file,
            generate_pdf_native,
            generate_pdf_engine,
            batch_export_native,
            merge_pdfs_native,
            scan_care_files_in_dir,
            save_text_file,
            read_text_file,
            read_image_data_url,
            open_file_native,
            get_device_hwid,
            check_license_status,
            check_license_heartbeat,
            activate_license_online,
            db_upsert_case,
            db_list_cases,
            db_toggle_pin,
            db_delete_case,
            db_check_duplicate_national_id,
            db_get_vault_stats,
            db_export_encrypted_backup,
            db_import_encrypted_backup
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
