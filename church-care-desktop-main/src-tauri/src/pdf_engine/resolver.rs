use serde_json::Value;
use std::collections::HashMap;

/// Checks if husband status represents an absent husband
pub fn is_husband_absent(husband_obj: &Value) -> bool {
    let status = husband_obj.get("status").and_then(|v| v.as_str()).unwrap_or("");
    let is_present = husband_obj.get("is_present").and_then(|v| v.as_bool()).unwrap_or(true);
    let name = husband_obj.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();

    if !is_present && !status.is_empty() {
        return true;
    }
    match status {
        "deceased" | "abandoned" | "apostate" | "separated" | "traveler" | "prisoner" | "other" => true,
        _ => {
            name.contains("متوفي")
                || name.contains("مرحوم")
                || name.contains("تارك")
                || name.contains("مسافر")
        }
    }
}

/// Checks if wife status represents an absent wife
pub fn is_wife_absent(wife_obj: &Value) -> bool {
    let status = wife_obj.get("status").and_then(|v| v.as_str()).unwrap_or("");
    let is_present = wife_obj.get("is_present").and_then(|v| v.as_bool()).unwrap_or(true);
    let name = wife_obj.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();

    if !is_present && !status.is_empty() {
        return true;
    }
    match status {
        "deceased" | "abandoned" | "apostate" | "separated" | "traveler" | "prisoner" | "other" => true,
        _ => {
            name.contains("متوفية")
                || name.contains("متوفي")
                || name.contains("المرحومة")
                || name.contains("تارك")
                || name.contains("مسافر")
        }
    }
}

/// Returns the Arabic display label for an absent husband's status
pub fn get_husband_status_label(husband: &Value) -> String {
    let st = husband.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if st == "other" {
        let custom = husband
            .get("custom_status")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !custom.is_empty() {
            return custom.to_string();
        }
    }
    match st {
        "deceased" => return "متوفي".to_string(),
        "abandoned" => return "تارك المنزل".to_string(),
        "apostate" => return "خارج الحظيرة".to_string(),
        "separated" => return "منفصل / طلاق".to_string(),
        "traveler" => return "مسافر / غائب".to_string(),
        "prisoner" => return "سجين / محبوس".to_string(),
        _ => {}
    }
    let name = husband.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    if name.contains("متوفي") || name.contains("المرحوم") || name.contains("مرحوم") {
        return "متوفي".to_string();
    }
    if name.contains("تارك") {
        return "تارك المنزل".to_string();
    }
    if name.contains("خارج الحظيرة") || name.contains("مرتد") {
        return "خارج الحظيرة".to_string();
    }
    if name.contains("منفصل") || name.contains("مطلق") {
        return "منفصل / طلاق".to_string();
    }
    if name.contains("سجين") {
        return "سجين / محبوس".to_string();
    }
    if name.contains("مسافر") {
        return "مسافر / غائب".to_string();
    }
    "متواجد (على قيد الحياة)".to_string()
}

/// Returns the Arabic display label for an absent wife's status
pub fn get_wife_status_label(wife: &Value) -> String {
    let st = wife.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if st == "other" {
        let custom = wife
            .get("custom_status")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !custom.is_empty() {
            return custom.to_string();
        }
    }
    match st {
        "deceased" => return "متوفية".to_string(),
        "abandoned" => return "تاركة المنزل".to_string(),
        "apostate" => return "خارج الحظيرة".to_string(),
        "separated" => return "منفصلة / طلاق".to_string(),
        "traveler" => return "مسافرة / غائبة".to_string(),
        "prisoner" => return "سجينة / محبوسة".to_string(),
        _ => {}
    }
    let name = wife.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    if name.contains("متوفية") || name.contains("متوفي") || name.contains("المرحومة") {
        return "متوفية".to_string();
    }
    if name.contains("تارك") {
        return "تاركة المنزل".to_string();
    }
    if name.contains("خارج الحظيرة") || name.contains("مرتد") {
        return "خارج الحظيرة".to_string();
    }
    if name.contains("منفصل") || name.contains("مطلق") {
        return "منفصلة / طلاق".to_string();
    }
    if name.contains("سجين") {
        return "سجينة / محبوسة".to_string();
    }
    if name.contains("مسافر") {
        return "مسافرة / غائبة".to_string();
    }
    "متواجدة (على قيد الحياة)".to_string()
}

pub fn get_effective_husband_display_name(husband: &Value) -> String {
    let name = husband.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    if !is_husband_absent(husband) {
        return name.to_string();
    }
    let status_label = get_husband_status_label(husband);
    if name.is_empty() {
        return status_label;
    }
    if name.contains(&status_label) || name.contains("متوفي") || name.contains("المرحوم") {
        return name.to_string();
    }
    format!("{} ({})", name, status_label)
}

pub fn get_effective_wife_display_name(wife: &Value) -> String {
    let name = wife.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    if !is_wife_absent(wife) {
        return name.to_string();
    }
    let status_label = get_wife_status_label(wife);
    if name.is_empty() {
        return status_label;
    }
    if name.contains(&status_label)
        || name.contains("متوفي")
        || name.contains("متوفية")
        || name.contains("المرحومة")
    {
        return name.to_string();
    }
    format!("{} ({})", name, status_label)
}

/// Computes head of household name following exact business rules from engine.py
pub fn get_head_of_household_name(data: &Value) -> String {
    let husband = data.pointer("/page2/husband");
    let wife = data.pointer("/page2/wife");
    let husband_name = husband
        .and_then(|h| h.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let wife_name = wife
        .and_then(|w| w.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let h_absent = husband.map(is_husband_absent).unwrap_or(false);
    let w_absent = wife.map(is_wife_absent).unwrap_or(false);

    if h_absent && !w_absent && !wife_name.is_empty() {
        return wife_name.to_string();
    }
    if w_absent && !h_absent && !husband_name.is_empty() {
        return husband_name.to_string();
    }
    if !h_absent && !husband_name.is_empty() {
        return husband_name.to_string();
    }
    if !w_absent && !wife_name.is_empty() {
        return wife_name.to_string();
    }
    if !husband_name.is_empty() {
        return husband_name.to_string();
    }
    if !wife_name.is_empty() {
        return wife_name.to_string();
    }
    data.pointer("/page6/family_head")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

/// Recursively traverses a JSON object by a dot-separated or bracket-indexed path
pub fn get_nested_value<'a>(data: &'a Value, path: &str) -> Option<&'a Value> {
    if path.is_empty() {
        return None;
    }

    let mut current = data;
    let normalized = path.replace('[', ".").replace(']', "");
    for part in normalized.split('.') {
        if part.is_empty() {
            continue;
        }
        if let Ok(idx) = part.parse::<usize>() {
            if let Some(arr) = current.as_array() {
                current = arr.get(idx)?;
            } else if let Some(obj) = current.as_object() {
                current = obj.get(part)?;
            } else {
                return None;
            }
        } else if let Some(obj) = current.as_object() {
            current = obj.get(part)?;
        } else {
            return None;
        }
    }
    Some(current)
}

fn value_to_string(val: &Value) -> Option<String> {
    match val {
        Value::Null => None,
        Value::String(s) => {
            if s.is_empty() {
                None
            } else {
                Some(s.clone())
            }
        }
        Value::Bool(b) => Some(if *b { "true".to_string() } else { "false".to_string() }),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn parse_numeric(val: Option<&Value>) -> f64 {
    match val {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => {
            let mut clean = s.replace("ج.م", "").replace(',', "").replace('٬', "").replace('٫', ".").trim().to_string();
            let arabic_digits = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
            for (i, d) in arabic_digits.iter().enumerate() {
                clean = clean.replace(d, &i.to_string());
            }
            // Extract first signed decimal number
            let mut num_str = String::new();
            let mut started = false;
            let mut has_dot = false;
            for ch in clean.chars() {
                if !started {
                    if ch.is_ascii_digit() || ch == '-' || ch == '+' {
                        num_str.push(ch);
                        started = true;
                    }
                } else if ch.is_ascii_digit() {
                    num_str.push(ch);
                } else if ch == '.' && !has_dot {
                    num_str.push(ch);
                    has_dot = true;
                } else {
                    break;
                }
            }
            num_str.parse::<f64>().unwrap_or(0.0)
        }
        _ => 0.0,
    }
}

/// Counts children + other residents income, counting each resident once (mirrors page4Calculations.ts)
fn calculate_family_members_income(data: &Value) -> f64 {
    let p3 = match data.get("page3") {
        Some(v) => v,
        None => return 0.0,
    };

    let mut total = 0.0;
    if let Some(members) = p3.get("family_members").and_then(|v| v.as_array()) {
        for m in members {
            total += parse_numeric(m.get("income"));
        }
    }

    let mut resident_income: HashMap<String, f64> = HashMap::new();
    if let Some(om) = p3.get("other_members") {
        if let Some(arr) = om.as_array() {
            for (i, item) in arr.iter().enumerate() {
                if item.get("income").is_some() {
                    resident_income.insert(i.to_string(), parse_numeric(item.get("income")));
                }
            }
        } else if let Some(map) = om.as_object() {
            for (k, item) in map {
                if item.get("income").is_some() {
                    resident_income.insert(k.clone(), parse_numeric(item.get("income")));
                }
            }
        }
    }

    if let Some(other_persons) = p3.get("other_persons").and_then(|v| v.as_array()) {
        for (idx, op) in other_persons.iter().enumerate() {
            let row_key = op
                .get("id")
                .and_then(|v| value_to_string(v))
                .unwrap_or_else(|| (idx + 1).to_string());
            resident_income
                .entry(row_key)
                .or_insert_with(|| parse_numeric(op.get("income")));
        }
    }

    for v in resident_income.values() {
        total += *v;
    }

    total
}

fn calculate_side_projects_and_pension(data: &Value) -> f64 {
    let p_val = parse_numeric(
        data.get("الدخل الشهري - معاش")
            .or_else(|| get_nested_value(data, "page4.income.pension"))
            .or_else(|| get_nested_value(data, "page4.pension")),
    );

    let project_groups: &[&[&str]] = &[
        &["الدخل الشهري - فرشة"],
        &["الدخل الشهري - كشك"],
        &["الدخل الشهري - محل"],
        &["الدخل الشهري - تجارة"],
        &["الدخل الشهري - تروسيكل"],
        &[
            "الدخل الشهري - انابيب بوتوجاز",
            "الدخل الشهري - انابيب بوتجاز",
            "الدخل الشهري - أنابيب بوتوجاز",
            "الدخل الشهري - أنابيب بوتجاز",
            "الدخل الشهري - أنابيب",
            "الدخل الشهري - انابيب",
        ],
        &["الدخل الشهري - تاكسي"],
        &["الدخل الشهري - مكنة خياطة وتطريز", "الدخل الشهري - مكنة خياطة"],
        &["الدخل الشهري - ثلاجة مشروبات", "الدخل الشهري - ثلاجة"],
        &["الدخل الشهري - تربية طيور", "الدخل الشهري - طيور"],
    ];

    let mut proj_sum = 0.0;
    for group in project_groups {
        for k in *group {
            if let Some(val) = data.get(*k) {
                if !val.is_null() && val.as_str() != Some("") {
                    proj_sum += parse_numeric(Some(val));
                    break;
                }
            }
        }
    }

    proj_sum + p_val
}

fn split_date_part(date_str: &str, part: &str) -> Option<String> {
    let normalized = date_str.trim().replace('-', "/");
    let parts: Vec<&str> = normalized.split('/').collect();
    if parts.len() != 3 {
        return None;
    }
    let (y, m, d) = if parts[0].len() == 4 {
        (parts[0], parts[1], parts[2])
    } else {
        (parts[2], parts[1], parts[0])
    };
    match part {
        "day" => Some(d.to_string()),
        "month" => Some(m.to_string()),
        "year" => Some(y.to_string()),
        _ => None,
    }
}

/// Resolves a field binding against the case study JSON data with 100% parity to engine.py
pub fn resolve_field_value(data: &Value, binding: &str, field_id: &str) -> String {
    if binding.is_empty() {
        return String::new();
    }

    // 0. Special intelligent formatting for absent/deceased husband or wife display name
    if binding == "page2.husband.name" {
        if let Some(h) = data.pointer("/page2/husband") {
            let formatted = get_effective_husband_display_name(h);
            if !formatted.is_empty() {
                return formatted;
            }
        }
    }
    if binding == "page2.wife.name" {
        if let Some(w) = data.pointer("/page2/wife") {
            let formatted = get_effective_wife_display_name(w);
            if !formatted.is_empty() {
                return formatted;
            }
        }
    }

    // 1. Direct nested path lookup
    if let Some(val) = get_nested_value(data, binding) {
        if let Some(s) = value_to_string(val) {
            return s;
        }
    }

    // 2. Direct root-level key check (e.g. "الدخل الشهري - كشك")
    if let Some(obj) = data.as_object() {
        if let Some(val) = obj.get(binding) {
            if let Some(s) = value_to_string(val) {
                return s;
            }
        }
    }

    // 3. Aliases resolution (complete parity with engine.py)
    let aliases: &[&str] = match binding {
        "page1.church_name" => &["Page1.churchName", "page1.churchName"],
        "page6.head_name" | "page6.family_head" => &["page6.family_head", "page6.head_name"],
        "page6.church_id" | "page6.church_records_id" => &["page6.church_records_id", "page1.church_study_id"],
        "page6.care_id" | "page6.cathedral_care_id" => &["page6.cathedral_care_id", "page1.cathedral_care_id"],
        "page6.member_id" | "page6.church_membership_id" => &["page6.church_membership_id", "page1.church_membership_id"],
        "page5.other_notes" | "page5.notes" => &["page5.notes", "page5.other_notes"],
        "page4.total_church_aid" | "page4.church_aid.Total" | "page4.church_aid_total" => {
            &["page4.total_church_aid", "page4.church_aid_total", "page4.church_aid.Total"]
        }
        "page4.church_aid_total_notes" | "page4.church_aid.purpose" => {
            &["page4.church_aid_total_notes", "page4.church_aid.purpose"]
        }
        "الدخل الشهري - معاش" | "page4.income.pension" | "page4.pension" => &[
            "الدخل الشهري - معاش",
            "page4.income.pension",
            "page4.pension",
        ],
        "page3.family_members_notes" | "Page3.comment1" => &["page3.family_members_notes", "Page3.comment1"],
        "page3.other_members_notes" | "Page3.comment2" => &["page3.other_members_notes", "Page3.comment2"],
        "page3.medical_conditions.continuous_treatment" | "Page3.medicine" | "page3.medicine" => &[
            "page3.medical_conditions.continuous_treatment",
            "Page3.medicine",
            "page3.medicine",
        ],
        "page2.gov_programs.has_ration_card" | "custom.select_6228" => {
            &["page2.gov_programs.has_ration_card", "custom.select_6228"]
        }
        "page2.housing_type" | "Page2.live" => &["page2.housing_type", "Page2.live", "page2.address.housing_type"],
        "page2.address.housing_notes" | "page2.address.notes" => {
            &["page2.address.housing_notes", "page2.address.notes"]
        }
        "page2.emergency_contacts[0].name" | "Page2.name1" => &["page2.emergency_contacts[0].name", "Page2.name1"],
        "page2.emergency_contacts[0].phone" | "Page2.number1" => &["page2.emergency_contacts[0].phone", "Page2.number1"],
        "page2.emergency_contacts[1].name" | "Page2.name2" => &["page2.emergency_contacts[1].name", "Page2.name2"],
        "page2.emergency_contacts[1].phone" | "Page2.number2" => &["page2.emergency_contacts[1].phone", "Page2.number2"],
        "page2.emergency_contacts[2].name" | "Page2.name3" => &["page2.emergency_contacts[2].name", "Page2.name3"],
        "page2.emergency_contacts[2].phone" | "Page2.number3" => &["page2.emergency_contacts[2].phone", "Page2.number3"],
        "page2.emergency_contacts[3].name" | "Page2.name4" => &["page2.emergency_contacts[3].name", "Page2.name4"],
        "page2.emergency_contacts[3].phone" | "Page2.number4" => &["page2.emergency_contacts[3].phone", "Page2.number4"],
        "husband_id_image" | "page1.husband_id_image" => &["husband_id_image", "page1.husband_id_image"],
        "husband_id_back_image" | "page1.husband_id_back_image" => &["husband_id_back_image", "page1.husband_id_back_image"],
        "wife_id_image" | "page1.wife_id_image" => &["wife_id_image", "page1.wife_id_image"],
        "wife_id_back_image" | "page1.wife_id_back_image" => &["wife_id_back_image", "page1.wife_id_back_image"],
        _ => &[],
    };

    for alt in aliases {
        if let Some(val) = get_nested_value(data, alt).or_else(|| data.get(*alt)) {
            if let Some(s) = value_to_string(val) {
                return s;
            }
        }
    }

    // 4. Date decomposition
    if let Some(part) = binding.strip_prefix("page1.") {
        if matches!(part, "day" | "month" | "year") {
            if let Some(study_date) = get_nested_value(data, "page1.study_date").and_then(|v| v.as_str()) {
                if let Some(res) = split_date_part(study_date, part) {
                    return res;
                }
            }
        }
    }

    if let Some(part) = binding.strip_prefix("page6.from_date_") {
        if let Some(date_str) = get_nested_value(data, "page6.from_date").and_then(|v| v.as_str()) {
            if let Some(res) = split_date_part(date_str, part) {
                return res;
            }
        }
    }

    if let Some(part) = binding.strip_prefix("page6.to_date_") {
        if let Some(date_str) = get_nested_value(data, "page6.to_date").and_then(|v| v.as_str()) {
            if let Some(res) = split_date_part(date_str, part) {
                return res;
            }
        }
    }

    // 5. Page 3 other residents fallback: page3.(family_other_members|other_members)[idx].sub_key -> page3.other_persons
    if let Some(rest) = binding
        .strip_prefix("page3.family_other_members[")
        .or_else(|| binding.strip_prefix("page3.other_members["))
    {
        if let Some((idx_str, sub_key)) = rest.split_once("].") {
            if let Ok(idx) = idx_str.parse::<usize>() {
                if let Some(p3) = data.get("page3") {
                    for container_key in ["family_other_members", "other_members"] {
                        if let Some(c) = p3.get(container_key) {
                            let item = if let Some(arr) = c.as_array() {
                                arr.get(idx)
                            } else if let Some(map) = c.as_object() {
                                map.get(&idx.to_string())
                            } else {
                                None
                            };
                            if let Some(val) = item.and_then(|o| o.get(sub_key)) {
                                if let Some(s) = value_to_string(val) {
                                    return s;
                                }
                            }
                        }
                    }

                    if let Some(other_persons) = p3.get("other_persons").and_then(|v| v.as_array()) {
                        let op = if idx > 0 && idx - 1 < other_persons.len() {
                            other_persons.get(idx - 1)
                        } else {
                            other_persons.iter().find(|c| {
                                c.get("id")
                                    .and_then(value_to_string)
                                    .map(|s| s == idx.to_string())
                                    .unwrap_or(false)
                            })
                        };
                        if let Some(op_obj) = op {
                            let mapped = match sub_key {
                                "name" => op_obj.get("name"),
                                "national_id" | "nid" => op_obj.get("national_id"),
                                "relavent" | "kinship" => op_obj.get("kinship").or_else(|| op_obj.get("relavent")),
                                "Status" | "social_status" => op_obj.get("social_status").or_else(|| op_obj.get("Status")),
                                "sYear" | "education_job" => op_obj.get("education_job").or_else(|| op_obj.get("sYear")),
                                "income" => op_obj.get("income"),
                                "confession_father" => op_obj.get("confession_father"),
                                _ => op_obj.get(sub_key),
                            };
                            if let Some(val) = mapped {
                                if let Some(s) = value_to_string(val) {
                                    return s;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 6. Special Head of Household for Page 6
    if binding == "page6.head_name" || binding == "page6.family_head" {
        let head = get_head_of_household_name(data);
        if !head.is_empty() {
            return head;
        }
    }

    // 7. Page 4 computed fallbacks
    if matches!(
        binding,
        "page4.church_aid.Total" | "page4.church_aid_total" | "page4.total_church_aid"
    ) {
        if let Some(arr) = get_nested_value(data, "page4.church_aid").and_then(|v| v.as_array()) {
            let tot: f64 = arr.iter().map(|item| parse_numeric(item.get("value"))).sum();
            if tot > 0.0 {
                return format!("{:.0}", tot);
            }
        }
    }

    if binding == "page4.income.base_salary" {
        let h_sal = parse_numeric(get_nested_value(data, "page2.husband.salary"));
        let w_sal = parse_numeric(get_nested_value(data, "page2.wife.salary"));
        let total_sal = h_sal + w_sal;
        if total_sal > 0.0 {
            return format!("{:.0}", total_sal);
        }
    }

    if binding == "page4.income.side_project" {
        let total = calculate_side_projects_and_pension(data);
        if total > 0.0 {
            return format!("{:.0}", total);
        }
    }

    if binding == "page4.income.relatives_aid" {
        let r_val = parse_numeric(
            data.get("الدخل الشهري - مساعدات احد الافراد")
                .or_else(|| data.get("الدخل الشهري - مساعدات أحد الأفراد")),
        );
        let fam_inc = calculate_family_members_income(data);
        let total = r_val + fam_inc;
        if total > 0.0 {
            return format!("{:.0}", total);
        }
    }

    if binding == "page4.income.total_income" {
        let mut tot = 0.0;
        for k in [
            "church_aid",
            "medical_aid",
            "study_aid",
            "base_salary",
            "side_project",
            "relatives_aid",
        ] {
            let direct = parse_numeric(get_nested_value(data, &format!("page4.income.{}", k)));
            if direct > 0.0 {
                tot += direct;
            } else if k == "base_salary" {
                tot += parse_numeric(get_nested_value(data, "page2.husband.salary"))
                    + parse_numeric(get_nested_value(data, "page2.wife.salary"));
            } else if k == "side_project" {
                tot += calculate_side_projects_and_pension(data);
            } else if k == "relatives_aid" {
                let r_val = parse_numeric(
                    data.get("الدخل الشهري - مساعدات احد الافراد")
                        .or_else(|| data.get("الدخل الشهري - مساعدات أحد الأفراد")),
                );
                tot += r_val + calculate_family_members_income(data);
            }
        }
        if tot > 0.0 {
            return format!("{:.0} ج.م", tot);
        }
    }

    if binding == "page4.expenses.total_expenses" {
        let mut tot = 0.0;
        for k in [
            "living_basics",
            "utilities",
            "phone",
            "rent",
            "medical",
            "education",
        ] {
            tot += parse_numeric(get_nested_value(data, &format!("page4.expenses.{}", k)));
        }
        if tot > 0.0 {
            return format!("{:.0} ج.م", tot);
        }
    }

    // 8. Fallback to checking field_id directly
    if !field_id.is_empty() {
        if let Some(val) = data.get(field_id) {
            if let Some(s) = value_to_string(val) {
                return s;
            }
        }
    }

    String::new()
}
