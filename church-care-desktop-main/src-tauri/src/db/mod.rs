use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::security::hwid;

const NONCE_LEN: usize = 12;
const BACKUP_MAGIC: &[u8; 8] = b"CCVLT001";

static DB_CONN: OnceLock<Mutex<Connection>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseRecord {
    pub id: String,
    pub file_path: Option<String>,
    pub head_name: String,
    pub spouse_name: String,
    pub national_id: String,
    pub church_study_id: String,
    pub cathedral_care_id: String,
    pub church_name: String,
    pub area: String,
    pub member_count: i64,
    pub total_income: String,
    pub total_expenses: String,
    pub is_pinned: bool,
    pub last_modified: i64,
    pub data: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateNationalIdMatch {
    pub case_id: String,
    pub head_name: String,
    pub church_study_id: String,
    pub person_name: String,
    pub role: String,
    pub national_id: String,
    pub last_modified: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStats {
    pub total_cases: i64,
    pub pinned_cases: i64,
    pub indexed_national_ids: i64,
    pub db_size_bytes: u64,
    pub db_path: String,
    pub encrypted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ExtractedPersonId {
    national_id: String,
    person_name: String,
    role: String,
}

/// Converts Eastern Arabic digits (٠-٩) to ASCII 0-9
pub fn to_latin_digits(input: &str) -> String {
    input
        .chars()
        .map(|c| match c {
            '٠' => '0',
            '١' => '1',
            '٢' => '2',
            '٣' => '3',
            '٤' => '4',
            '٥' => '5',
            '٦' => '6',
            '٧' => '7',
            '٨' => '8',
            '٩' => '9',
            _ => c,
        })
        .collect()
}

/// Sanitizes a National ID to pure ASCII digits
pub fn sanitize_national_id(raw: &str) -> String {
    to_latin_digits(raw)
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect()
}

/// Normalizes Arabic text for typo-tolerant FTS5 search
pub fn normalize_arabic(input: &str) -> String {
    let latin = to_latin_digits(input);
    let mut out = String::with_capacity(latin.len());
    let mut prev_space = true;

    for ch in latin.chars() {
        // Strip Arabic diacritics (Tashkeel) and Tatweel
        if matches!(
            ch,
            '\u{064B}'..='\u{065F}' | '\u{0670}' | '\u{0640}'
        ) {
            continue;
        }
        let mapped = match ch {
            'أ' | 'إ' | 'آ' | 'ٱ' => 'ا',
            'ة' => 'ه',
            'ى' => 'ي',
            c if c.is_whitespace() => ' ',
            c => c.to_ascii_lowercase(),
        };
        if mapped == ' ' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(mapped);
            prev_space = false;
        }
    }

    out.trim().to_string()
}

/// Derives the 256-bit machine-bound vault key from persistent HWID + domain secret
fn derive_machine_vault_key() -> [u8; 32] {
    let hw = hwid::get_hardware_id();
    let mut hasher = Sha256::new();
    hasher.update(obfstr::obfstr!("ChurchCare::Vault2027::AES256GCM::MachineKey::v1").as_bytes());
    hasher.update(b"::");
    hasher.update(hw.as_bytes());
    hasher.finalize().into()
}

/// Derives the portable backup key so `.carevault` backups can be restored on another church machine
fn derive_portable_backup_key() -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(obfstr::obfstr!("ChurchCare::PortableBackup::AES256GCM::2027::v1").as_bytes());
    hasher.finalize().into()
}

fn encrypt_bytes(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| format!("فشل تهيئة مفتاح التشفير: {}", e))?;
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, plaintext)
        .map_err(|e| format!("فشل تشفير بيانات الحالة: {}", e))?;

    let mut out = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

fn decrypt_bytes(key: &[u8; 32], blob: &[u8]) -> Result<Vec<u8>, String> {
    if blob.len() <= NONCE_LEN {
        return Err("بيانات مشفرة غير صالحة أو تالفة".to_string());
    }
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| format!("فشل تهيئة مفتاح فك التشفير: {}", e))?;
    let nonce = Nonce::from_slice(&blob[..NONCE_LEN]);
    cipher
        .decrypt(nonce, &blob[NONCE_LEN..])
        .map_err(|_| "فشل فك تشفير بيانات الحالة (مفتاح غير مطابق أو ملف تالف)".to_string())
}

/// Resolves the SQLite database file path in the user's AppData/Home directory
pub fn get_default_db_path() -> PathBuf {
    if let Ok(app_data) = std::env::var("APPDATA") {
        let dir = PathBuf::from(app_data).join("ChurchCare");
        let _ = fs::create_dir_all(&dir);
        return dir.join("churchcare_vault.db");
    }
    if let Ok(home) = std::env::var("HOME") {
        let dir = PathBuf::from(home).join(".churchcare");
        let _ = fs::create_dir_all(&dir);
        return dir.join("churchcare_vault.db");
    }
    PathBuf::from("churchcare_vault.db")
}

/// Initializes schema, WAL mode, FTS5 table, and National ID index on a connection
pub fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
        PRAGMA temp_store = MEMORY;

        CREATE TABLE IF NOT EXISTS cases (
            id TEXT PRIMARY KEY NOT NULL,
            file_path TEXT,
            head_name TEXT NOT NULL DEFAULT '',
            spouse_name TEXT NOT NULL DEFAULT '',
            national_id TEXT NOT NULL DEFAULT '',
            church_study_id TEXT NOT NULL DEFAULT '',
            cathedral_care_id TEXT NOT NULL DEFAULT '',
            church_name TEXT NOT NULL DEFAULT '',
            area TEXT NOT NULL DEFAULT '',
            member_count INTEGER NOT NULL DEFAULT 1,
            total_income TEXT NOT NULL DEFAULT '',
            total_expenses TEXT NOT NULL DEFAULT '',
            is_pinned INTEGER NOT NULL DEFAULT 0,
            last_modified INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL DEFAULT 0,
            data_enc BLOB NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_cases_pinned_modified
            ON cases (is_pinned DESC, last_modified DESC);

        CREATE TABLE IF NOT EXISTS case_national_ids (
            national_id TEXT NOT NULL,
            case_id TEXT NOT NULL,
            person_name TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (national_id, case_id, role, person_name),
            FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_case_national_ids_nid
            ON case_national_ids (national_id);

        CREATE VIRTUAL TABLE IF NOT EXISTS cases_fts USING fts5(
            case_id UNINDEXED,
            search_text
        );
        "#,
    )
    .map_err(|e| format!("فشل تهيئة قاعدة البيانات المحلية: {}", e))?;

    Ok(())
}

fn get_connection() -> Result<&'static Mutex<Connection>, String> {
    if let Some(m) = DB_CONN.get() {
        return Ok(m);
    }
    let db_path = get_default_db_path();
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("فشل فتح قاعدة البيانات ({}): {}", db_path.display(), e))?;
    init_schema(&conn)?;
    let _ = DB_CONN.set(Mutex::new(conn));
    Ok(DB_CONN.get().unwrap())
}

/// Extracts all valid-looking National IDs (>= 8 digits) from a CaseStudyData JSON
fn extract_all_national_ids(data: &Value) -> Vec<ExtractedPersonId> {
    let mut list = Vec::new();

    if let Some(husband) = data.pointer("/page2/husband") {
        let nid = sanitize_national_id(
            husband
                .get("national_id")
                .and_then(|v| v.as_str())
                .unwrap_or(""),
        );
        if nid.len() >= 8 {
            let name = husband
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            list.push(ExtractedPersonId {
                national_id: nid,
                person_name: name,
                role: "الزوج".to_string(),
            });
        }
    }

    if let Some(wife) = data.pointer("/page2/wife") {
        let nid = sanitize_national_id(
            wife.get("national_id")
                .and_then(|v| v.as_str())
                .unwrap_or(""),
        );
        if nid.len() >= 8 {
            let name = wife
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            list.push(ExtractedPersonId {
                national_id: nid,
                person_name: name,
                role: "الزوجة".to_string(),
            });
        }
    }

    if let Some(members) = data.pointer("/page3/family_members").and_then(|v| v.as_array()) {
        for m in members {
            let nid = sanitize_national_id(
                m.get("national_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            );
            if nid.len() >= 8 {
                let name = m
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let relation = m
                    .get("relation")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let role = if relation.is_empty() {
                    "فرد أسرة".to_string()
                } else {
                    relation.to_string()
                };
                list.push(ExtractedPersonId {
                    national_id: nid,
                    person_name: name,
                    role,
                });
            }
        }
    }

    if let Some(others) = data.pointer("/page3/other_persons").and_then(|v| v.as_array()) {
        for op in others {
            let nid = sanitize_national_id(
                op.get("national_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            );
            if nid.len() >= 8 {
                let name = op
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                list.push(ExtractedPersonId {
                    national_id: nid,
                    person_name: name,
                    role: "مقيم بالمنزل".to_string(),
                });
            }
        }
    }

    list
}

fn build_fts_search_text(record: &CaseRecord, extracted_ids: &[ExtractedPersonId]) -> String {
    let mut parts = vec![
        normalize_arabic(&record.head_name),
        normalize_arabic(&record.spouse_name),
        sanitize_national_id(&record.national_id),
        normalize_arabic(&record.church_study_id),
        normalize_arabic(&record.cathedral_care_id),
        normalize_arabic(&record.church_name),
        normalize_arabic(&record.area),
    ];
    for item in extracted_ids {
        parts.push(item.national_id.clone());
        parts.push(normalize_arabic(&item.person_name));
    }
    parts
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Inserts or updates a case record in the encrypted SQLite vault
pub fn upsert_case_on_conn(
    conn: &Connection,
    key: &[u8; 32],
    record: &CaseRecord,
) -> Result<CaseRecord, String> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let last_modified = if record.last_modified > 0 {
        record.last_modified
    } else {
        now_ms
    };

    // Preserve existing pin state if caller didn't explicitly pin
    let existing_pin: Option<i64> = conn
        .query_row(
            "SELECT is_pinned FROM cases WHERE id = ?1",
            params![record.id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("خطأ في قراءة حالة التثبيت: {}", e))?;

    let is_pinned = record.is_pinned || existing_pin.unwrap_or(0) != 0;

    let payload_bytes = serde_json::to_vec(&record.data)
        .map_err(|e| format!("فشل تحويل بيانات الحالة إلى JSON: {}", e))?;
    let encrypted_blob = encrypt_bytes(key, &payload_bytes)?;

    let extracted_ids = extract_all_national_ids(&record.data);
    let fts_text = build_fts_search_text(record, &extracted_ids);

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("فشل بدء معاملة قاعدة البيانات: {}", e))?;

    tx.execute(
        r#"
        INSERT INTO cases (
            id, file_path, head_name, spouse_name, national_id,
            church_study_id, cathedral_care_id, church_name, area,
            member_count, total_income, total_expenses,
            is_pinned, last_modified, created_at, data_enc
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5,
            ?6, ?7, ?8, ?9,
            ?10, ?11, ?12,
            ?13, ?14, ?15, ?16
        )
        ON CONFLICT(id) DO UPDATE SET
            file_path = COALESCE(excluded.file_path, cases.file_path),
            head_name = excluded.head_name,
            spouse_name = excluded.spouse_name,
            national_id = excluded.national_id,
            church_study_id = excluded.church_study_id,
            cathedral_care_id = excluded.cathedral_care_id,
            church_name = excluded.church_name,
            area = excluded.area,
            member_count = excluded.member_count,
            total_income = excluded.total_income,
            total_expenses = excluded.total_expenses,
            is_pinned = excluded.is_pinned,
            last_modified = excluded.last_modified,
            data_enc = excluded.data_enc
        "#,
        params![
            record.id,
            record.file_path,
            record.head_name,
            record.spouse_name,
            sanitize_national_id(&record.national_id),
            record.church_study_id,
            record.cathedral_care_id,
            record.church_name,
            record.area,
            record.member_count.max(1),
            record.total_income,
            record.total_expenses,
            if is_pinned { 1 } else { 0 },
            last_modified,
            now_ms,
            encrypted_blob
        ],
    )
    .map_err(|e| format!("فشل حفظ الحالة في قاعدة البيانات: {}", e))?;

    // Refresh National IDs index for this case
    tx.execute(
        "DELETE FROM case_national_ids WHERE case_id = ?1",
        params![record.id],
    )
    .map_err(|e| format!("فشل تحديث فهرس الأرقام القومية: {}", e))?;

    for item in &extracted_ids {
        tx.execute(
            "INSERT OR IGNORE INTO case_national_ids (national_id, case_id, person_name, role) VALUES (?1, ?2, ?3, ?4)",
            params![item.national_id, record.id, item.person_name, item.role],
        )
        .map_err(|e| format!("فشل فهرسة الرقم القومي: {}", e))?;
    }

    // Refresh FTS5 search entry
    tx.execute(
        "DELETE FROM cases_fts WHERE case_id = ?1",
        params![record.id],
    )
    .map_err(|e| format!("فشل تحديث فهرس البحث: {}", e))?;

    tx.execute(
        "INSERT INTO cases_fts (case_id, search_text) VALUES (?1, ?2)",
        params![record.id, fts_text],
    )
    .map_err(|e| format!("فشل إدراج بيانات البحث: {}", e))?;

    tx.commit()
        .map_err(|e| format!("فشل تأكيد حفظ الحالة: {}", e))?;

    let mut saved = record.clone();
    saved.is_pinned = is_pinned;
    saved.last_modified = last_modified;
    Ok(saved)
}

fn row_to_case_record(row: &rusqlite::Row, key: &[u8; 32]) -> Result<CaseRecord, String> {
    let data_enc: Vec<u8> = row
        .get(14)
        .map_err(|e| format!("خطأ في قراءة البيانات المشفرة: {}", e))?;
    let decrypted = decrypt_bytes(key, &data_enc)?;
    let data: Value = serde_json::from_slice(&decrypted)
        .map_err(|e| format!("خطأ في قراءة JSON بعد فك التشفير: {}", e))?;

    Ok(CaseRecord {
        id: row.get(0).unwrap_or_default(),
        file_path: row.get(1).unwrap_or(None),
        head_name: row.get(2).unwrap_or_default(),
        spouse_name: row.get(3).unwrap_or_default(),
        national_id: row.get(4).unwrap_or_default(),
        church_study_id: row.get(5).unwrap_or_default(),
        cathedral_care_id: row.get(6).unwrap_or_default(),
        church_name: row.get(7).unwrap_or_default(),
        area: row.get(8).unwrap_or_default(),
        member_count: row.get(9).unwrap_or(1),
        total_income: row.get(10).unwrap_or_default(),
        total_expenses: row.get(11).unwrap_or_default(),
        is_pinned: row.get::<_, i64>(12).unwrap_or(0) != 0,
        last_modified: row.get(13).unwrap_or(0),
        data,
    })
}

/// Lists all cases (or filters via FTS5 when `query` is non-empty), pinned first then last_modified DESC
pub fn list_or_search_cases_on_conn(
    conn: &Connection,
    key: &[u8; 32],
    query: Option<&str>,
    limit: Option<i64>,
) -> Result<Vec<CaseRecord>, String> {
    let max_rows = limit.unwrap_or(500).clamp(1, 5000);
    let q_norm = query.map(normalize_arabic).unwrap_or_default();

    let mut results = Vec::new();

    if q_norm.is_empty() {
        let mut stmt = conn
            .prepare(
                r#"
                SELECT id, file_path, head_name, spouse_name, national_id,
                       church_study_id, cathedral_care_id, church_name, area,
                       member_count, total_income, total_expenses,
                       is_pinned, last_modified, data_enc
                FROM cases
                ORDER BY is_pinned DESC, last_modified DESC
                LIMIT ?1
                "#,
            )
            .map_err(|e| format!("فشل تحضير استعلام الحالات: {}", e))?;

        let rows = stmt
            .query_map(params![max_rows], |row| Ok(row_to_case_record(row, key)))
            .map_err(|e| format!("فشل استرجاع الحالات: {}", e))?;

        for r in rows {
            if let Ok(Ok(rec)) = r {
                results.push(rec);
            }
        }
    } else {
        // Build prefix FTS5 query: every token becomes `"token"*` so partial Arabic words & NID prefixes match instantaneously
        let fts_expr = q_norm
            .split_whitespace()
            .map(|tok| {
                let clean = tok.replace('"', "");
                format!("\"{}\"*", clean)
            })
            .collect::<Vec<_>>()
            .join(" ");

        let mut stmt = conn
            .prepare(
                r#"
                SELECT c.id, c.file_path, c.head_name, c.spouse_name, c.national_id,
                       c.church_study_id, c.cathedral_care_id, c.church_name, c.area,
                       c.member_count, c.total_income, c.total_expenses,
                       c.is_pinned, c.last_modified, c.data_enc
                FROM cases c
                INNER JOIN cases_fts f ON f.case_id = c.id
                WHERE cases_fts MATCH ?1
                ORDER BY c.is_pinned DESC, c.last_modified DESC
                LIMIT ?2
                "#,
            )
            .map_err(|e| format!("فشل تحضير استعلام البحث: {}", e))?;

        let rows = stmt
            .query_map(params![fts_expr, max_rows], |row| Ok(row_to_case_record(row, key)))
            .map_err(|e| format!("فشل تنفيذ البحث في الحالات: {}", e))?;

        for r in rows {
            if let Ok(Ok(rec)) = r {
                results.push(rec);
            }
        }
    }

    Ok(results)
}

/// Checks if a National ID already exists in any other case inside the encrypted vault
pub fn check_duplicate_national_id_on_conn(
    conn: &Connection,
    national_id: &str,
    exclude_case_id: Option<&str>,
) -> Result<Vec<DuplicateNationalIdMatch>, String> {
    let clean_nid = sanitize_national_id(national_id);
    if clean_nid.len() < 8 {
        return Ok(Vec::new());
    }

    let exclude = exclude_case_id.unwrap_or("").trim();

    let mut stmt = conn
        .prepare(
            r#"
            SELECT n.case_id, c.head_name, c.church_study_id, n.person_name, n.role, n.national_id, c.last_modified
            FROM case_national_ids n
            INNER JOIN cases c ON c.id = n.case_id
            WHERE n.national_id = ?1
              AND (?2 = '' OR n.case_id != ?2)
            ORDER BY c.last_modified DESC
            LIMIT 10
            "#,
        )
        .map_err(|e| format!("فشل فحص تكرار الرقم القومي: {}", e))?;

    let rows = stmt
        .query_map(params![clean_nid, exclude], |row| {
            Ok(DuplicateNationalIdMatch {
                case_id: row.get(0)?,
                head_name: row.get(1)?,
                church_study_id: row.get(2)?,
                person_name: row.get(3)?,
                role: row.get(4)?,
                national_id: row.get(5)?,
                last_modified: row.get(6)?,
            })
        })
        .map_err(|e| format!("فشل قراءة نتائج فحص التكرار: {}", e))?;

    let mut matches = Vec::new();
    for r in rows {
        if let Ok(m) = r {
            matches.push(m);
        }
    }
    Ok(matches)
}

pub fn toggle_pin_on_conn(conn: &Connection, id: &str) -> Result<bool, String> {
    let current: Option<i64> = conn
        .query_row("SELECT is_pinned FROM cases WHERE id = ?1", params![id], |r| r.get(0))
        .optional()
        .map_err(|e| format!("فشل قراءة حالة التثبيت: {}", e))?;

    let Some(val) = current else {
        return Err("الحالة غير موجودة في قاعدة البيانات".to_string());
    };
    let next = if val == 0 { 1 } else { 0 };
    conn.execute(
        "UPDATE cases SET is_pinned = ?1 WHERE id = ?2",
        params![next, id],
    )
    .map_err(|e| format!("فشل تحديث حالة التثبيت: {}", e))?;

    Ok(next != 0)
}

pub fn delete_case_on_conn(conn: &Connection, id: &str) -> Result<bool, String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("فشل بدء معاملة الحذف: {}", e))?;
    tx.execute("DELETE FROM case_national_ids WHERE case_id = ?1", params![id])
        .map_err(|e| format!("فشل حذف فهرس الأرقام القومية: {}", e))?;
    tx.execute("DELETE FROM cases_fts WHERE case_id = ?1", params![id])
        .map_err(|e| format!("فشل حذف فهرس البحث: {}", e))?;
    let affected = tx
        .execute("DELETE FROM cases WHERE id = ?1", params![id])
        .map_err(|e| format!("فشل حذف الحالة: {}", e))?;
    tx.commit()
        .map_err(|e| format!("فشل تأكيد الحذف: {}", e))?;
    Ok(affected > 0)
}

pub fn get_stats_on_conn(conn: &Connection, db_path: &Path) -> Result<VaultStats, String> {
    let total_cases: i64 = conn
        .query_row("SELECT COUNT(*) FROM cases", [], |r| r.get(0))
        .unwrap_or(0);
    let pinned_cases: i64 = conn
        .query_row("SELECT COUNT(*) FROM cases WHERE is_pinned = 1", [], |r| r.get(0))
        .unwrap_or(0);
    let indexed_national_ids: i64 = conn
        .query_row("SELECT COUNT(*) FROM case_national_ids", [], |r| r.get(0))
        .unwrap_or(0);
    let db_size_bytes = fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);

    Ok(VaultStats {
        total_cases,
        pinned_cases,
        indexed_national_ids,
        db_size_bytes,
        db_path: db_path.to_string_lossy().to_string(),
        encrypted: true,
    })
}

/// Exports all cases into a portable AES-256-GCM encrypted `.carevault` backup file
pub fn export_encrypted_backup_on_conn(
    conn: &Connection,
    machine_key: &[u8; 32],
    dest_path: &Path,
) -> Result<usize, String> {
    let cases = list_or_search_cases_on_conn(conn, machine_key, None, Some(5000))?;
    let count = cases.len();
    let json_bytes = serde_json::to_vec(&cases)
        .map_err(|e| format!("فشل تسلسل بيانات النسخة الاحتياطية: {}", e))?;

    let backup_key = derive_portable_backup_key();
    let encrypted = encrypt_bytes(&backup_key, &json_bytes)?;

    if let Some(parent) = dest_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let mut file_bytes = Vec::with_capacity(BACKUP_MAGIC.len() + encrypted.len());
    file_bytes.extend_from_slice(BACKUP_MAGIC);
    file_bytes.extend_from_slice(&encrypted);

    fs::write(dest_path, file_bytes)
        .map_err(|e| format!("فشل كتابة ملف النسخة الاحتياطية المشفرة: {}", e))?;

    Ok(count)
}

/// Imports and merges cases from an encrypted `.carevault` backup file into the local vault
pub fn import_encrypted_backup_on_conn(
    conn: &Connection,
    machine_key: &[u8; 32],
    src_path: &Path,
) -> Result<usize, String> {
    let raw = fs::read(src_path)
        .map_err(|e| format!("فشل قراءة ملف النسخة الاحتياطية: {}", e))?;
    if raw.len() <= BACKUP_MAGIC.len() + NONCE_LEN || &raw[..BACKUP_MAGIC.len()] != BACKUP_MAGIC {
        return Err("ملف النسخة الاحتياطية غير صالح (ليس بصيغة ChurchCare Vault المشفرة)".to_string());
    }

    let backup_key = derive_portable_backup_key();
    let decrypted = decrypt_bytes(&backup_key, &raw[BACKUP_MAGIC.len()..])?;
    let cases: Vec<CaseRecord> = serde_json::from_slice(&decrypted)
        .map_err(|e| format!("فشل قراءة الحالات من النسخة الاحتياطية: {}", e))?;

    let mut imported = 0usize;
    for rec in &cases {
        upsert_case_on_conn(conn, machine_key, rec)?;
        imported += 1;
    }
    Ok(imported)
}

// --- Public Facade using global singleton connection ---

pub fn upsert_case(record: &CaseRecord) -> Result<CaseRecord, String> {
    let mutex = get_connection()?;
    let conn = mutex.lock().map_err(|_| "تعذر قفل قاعدة البيانات".to_string())?;
    let key = derive_machine_vault_key();
    upsert_case_on_conn(&conn, &key, record)
}

pub fn list_or_search_cases(query: Option<&str>, limit: Option<i64>) -> Result<Vec<CaseRecord>, String> {
    let mutex = get_connection()?;
    let conn = mutex.lock().map_err(|_| "تعذر قفل قاعدة البيانات".to_string())?;
    let key = derive_machine_vault_key();
    list_or_search_cases_on_conn(&conn, &key, query, limit)
}

pub fn check_duplicate_national_id(
    national_id: &str,
    exclude_case_id: Option<&str>,
) -> Result<Vec<DuplicateNationalIdMatch>, String> {
    let mutex = get_connection()?;
    let conn = mutex.lock().map_err(|_| "تعذر قفل قاعدة البيانات".to_string())?;
    check_duplicate_national_id_on_conn(&conn, national_id, exclude_case_id)
}

pub fn toggle_pin(id: &str) -> Result<bool, String> {
    let mutex = get_connection()?;
    let conn = mutex.lock().map_err(|_| "تعذر قفل قاعدة البيانات".to_string())?;
    toggle_pin_on_conn(&conn, id)
}

pub fn delete_case(id: &str) -> Result<bool, String> {
    let mutex = get_connection()?;
    let conn = mutex.lock().map_err(|_| "تعذر قفل قاعدة البيانات".to_string())?;
    delete_case_on_conn(&conn, id)
}

pub fn get_vault_stats() -> Result<VaultStats, String> {
    let mutex = get_connection()?;
    let conn = mutex.lock().map_err(|_| "تعذر قفل قاعدة البيانات".to_string())?;
    get_stats_on_conn(&conn, &get_default_db_path())
}

pub fn export_encrypted_backup(dest_path: &str) -> Result<usize, String> {
    let mutex = get_connection()?;
    let conn = mutex.lock().map_err(|_| "تعذر قفل قاعدة البيانات".to_string())?;
    let key = derive_machine_vault_key();
    export_encrypted_backup_on_conn(&conn, &key, Path::new(dest_path))
}

pub fn import_encrypted_backup(src_path: &str) -> Result<usize, String> {
    let mutex = get_connection()?;
    let conn = mutex.lock().map_err(|_| "تعذر قفل قاعدة البيانات".to_string())?;
    let key = derive_machine_vault_key();
    import_encrypted_backup_on_conn(&conn, &key, Path::new(src_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_key() -> [u8; 32] {
        let mut hasher = Sha256::new();
        hasher.update(b"test-key-churchcare-2027");
        hasher.finalize().into()
    }

    fn make_sample_case(id: &str, head: &str, husband_nid: &str, child_nid: &str) -> CaseRecord {
        CaseRecord {
            id: id.to_string(),
            file_path: None,
            head_name: head.to_string(),
            spouse_name: "مريم سمير".to_string(),
            national_id: husband_nid.to_string(),
            church_study_id: "ST-101".to_string(),
            cathedral_care_id: "CC-50".to_string(),
            church_name: "كنيسة الشهيد أبي سيفين".to_string(),
            area: "القلج".to_string(),
            member_count: 3,
            total_income: "4500".to_string(),
            total_expenses: "5200".to_string(),
            is_pinned: false,
            last_modified: 1_700_000_000_000,
            data: serde_json::json!({
                "page1": { "church_study_id": "ST-101" },
                "page2": {
                    "husband": { "name": head, "national_id": husband_nid },
                    "wife": { "name": "مريم سمير", "national_id": "29005101401222" }
                },
                "page3": {
                    "family_members": [
                        { "name": "يوسف مينا", "relation": "ابن", "national_id": child_nid }
                    ]
                }
            }),
        }
    }

    #[test]
    fn test_encrypted_upsert_fts_and_duplicate_nid_detection() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let key = test_key();

        let rec1 = make_sample_case("case_1", "أحمد إبراهيم", "28504121401235", "30901010602019");
        upsert_case_on_conn(&conn, &key, &rec1).unwrap();

        // Verify stored blob is actually encrypted (does not contain plaintext name or NID)
        let raw_blob: Vec<u8> = conn
            .query_row("SELECT data_enc FROM cases WHERE id = 'case_1'", [], |r| r.get(0))
            .unwrap();
        let raw_str = String::from_utf8_lossy(&raw_blob);
        assert!(!raw_str.contains("28504121401235"), "Payload must be AES-256-GCM encrypted");

        // Arabic normalization + FTS5 search ("احمد" finds "أحمد", Eastern digits find Latin ID)
        let found_ar = list_or_search_cases_on_conn(&conn, &key, Some("احمد"), None).unwrap();
        assert_eq!(found_ar.len(), 1);
        assert_eq!(found_ar[0].id, "case_1");

        let found_nid = list_or_search_cases_on_conn(&conn, &key, Some("٣٠٩٠١٠١٠٦٠٢٠١٩"), None).unwrap();
        assert_eq!(found_nid.len(), 1);

        // Duplicate National ID detection for child NID (06 governorate) across another case
        let dups = check_duplicate_national_id_on_conn(&conn, "30901010602019", Some("case_2")).unwrap();
        assert_eq!(dups.len(), 1);
        assert_eq!(dups[0].case_id, "case_1");
        assert_eq!(dups[0].person_name, "يوسف مينا");
        assert_eq!(dups[0].role, "ابن");

        // Excluding the same case returns 0 duplicates
        let self_dups = check_duplicate_national_id_on_conn(&conn, "30901010602019", Some("case_1")).unwrap();
        assert_eq!(self_dups.len(), 0);
    }

    #[test]
    fn test_encrypted_vault_backup_and_restore() {
        let conn1 = Connection::open_in_memory().unwrap();
        init_schema(&conn1).unwrap();
        let key1 = test_key();

        let rec = make_sample_case("case_backup", "مينا سامي", "28504121401235", "30901010602019");
        upsert_case_on_conn(&conn1, &key1, &rec).unwrap();

        let tmp = std::env::temp_dir().join("churchcare_test_backup.carevault");
        let exported = export_encrypted_backup_on_conn(&conn1, &key1, &tmp).unwrap();
        assert_eq!(exported, 1);

        // Restore into a completely fresh DB with a DIFFERENT machine key
        let conn2 = Connection::open_in_memory().unwrap();
        init_schema(&conn2).unwrap();
        let key2: [u8; 32] = Sha256::digest(b"another-church-machine-key").into();

        let imported = import_encrypted_backup_on_conn(&conn2, &key2, &tmp).unwrap();
        assert_eq!(imported, 1);

        let all = list_or_search_cases_on_conn(&conn2, &key2, None, None).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].head_name, "مينا سامي");

        let _ = fs::remove_file(tmp);
    }
}
