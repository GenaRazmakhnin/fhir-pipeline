use super::*;
use chrono::{Datelike, Duration, NaiveDate};
use hmac::{Hmac, Mac};

pub fn contract(data: &mut Value, settings: &Value) -> Result<usize> {
    let rules = settings["rules"].as_array().context("Missing contract")?;
    let mut violations = 0;
    fn visit(v: &mut Value, rules: &[Value], drop_ok: bool, bad: &mut usize) -> bool {
        if let Some(a) = v.as_array_mut() {
            a.retain_mut(|x| visit(x, rules, true, bad));
            return true;
        }
        let kind = v["resourceType"].as_str().unwrap_or("JSON").to_owned();
        let Some(rule) = rules.iter().find(|r| r["type"] == kind) else {
            if kind == "JSON"
                && let Some(obj) = v.as_object_mut()
                && obj
                    .values()
                    .any(|x| x.is_array() || x["resourceType"].is_string())
            {
                for x in obj.values_mut() {
                    visit(x, rules, false, bad);
                }
                return true;
            }
            if !drop_ok {
                *bad += 1
            }
            return false;
        };
        if rule["enabled"] != true || !v.is_object() {
            if !drop_ok || !v.is_object() {
                *bad += 1
            }
            return false;
        }
        let mut found = HashSet::new();
        let pass: HashSet<_> = list(&rule["pass"]).iter().map(text).collect();
        project(v, "", &kind, &pass, &mut found, rules, bad);
        *bad += list(&rule["required"])
            .iter()
            .filter(|k| !found.contains(text(k)))
            .count();
        true
    }
    fn project(
        v: &mut Value,
        path: &str,
        kind: &str,
        pass: &HashSet<&str>,
        found: &mut HashSet<String>,
        rules: &[Value],
        bad: &mut usize,
    ) -> bool {
        if let Some(a) = v.as_array_mut() {
            a.retain_mut(|x| project(x, path, kind, pass, found, rules, bad));
            return true;
        }
        if !path.is_empty() && v["resourceType"].is_string() {
            return visit(v, rules, false, bad);
        }
        let optional = v["type"] == "collection";
        let Some(o) = v.as_object_mut() else {
            return true;
        };
        let empty = o.is_empty();
        o.retain(|k, x| {
            if path.is_empty()
                && kind != "JSON"
                && (k == "resourceType" || k == "id" || kind == "Bundle" && k == "type")
            {
                return true;
            }
            if path.is_empty()
                && kind == "Bundle"
                && k == "entry"
                && let Some(entries) = x.as_array_mut()
            {
                entries.retain_mut(|e| {
                    !e["resource"]["resourceType"].is_string()
                        || visit(&mut e["resource"], rules, optional, bad)
                });
                return true;
            }
            let p = if path.is_empty() {
                k.clone()
            } else {
                format!("{path}.{k}")
            };
            if k.contains('.') || !pass.contains(p.as_str()) {
                return false;
            }
            let had = filled(x);
            if !project(x, &p, kind, pass, found, rules, bad) {
                return false;
            }
            if filled(x) {
                found.insert(p);
                true
            } else {
                !had
            }
        });
        path.is_empty() || empty || !o.is_empty()
    }
    visit(data, rules, false, &mut violations);
    Ok(violations)
}

struct Mask<'a> {
    policy: &'a Value,
    key: [u8; 32],
}
impl Mask<'_> {
    fn token(&self, s: &str) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.key).unwrap();
        mac.update(s.as_bytes());
        format!("{:x}", mac.finalize().into_bytes())[..32].into()
    }
    fn id(&self, s: &str) -> String {
        if s.len() == 36 && uuid::Uuid::parse_str(s).is_ok() {
            let t = self.token(&s.to_lowercase());
            format!(
                "{}-{}-4{}-8{}-{}",
                &t[..8],
                &t[8..12],
                &t[13..16],
                &t[17..20],
                &t[20..]
            )
        } else {
            self.token(s)
        }
    }
    fn link(&self, s: &str) -> String {
        if let Some(id) = s.strip_prefix('#') {
            return format!("#{}", self.id(id));
        }
        if s.get(..9)
            .is_some_and(|p| p.eq_ignore_ascii_case("urn:uuid:"))
        {
            return format!("urn:uuid:{}", self.id(&s[9..]));
        }
        let (base, tail) = s.split_at(s.rfind("/_history/").unwrap_or(s.len()));
        if let Some((prefix, id)) = base.rsplit_once('/') {
            format!("{prefix}/{}{tail}", self.id(id))
        } else {
            self.id(s)
        }
    }
    fn visit(&self, v: &mut Value, kind: &str, path: &str) -> bool {
        let linked = self.policy["linkIds"] == true
            && (path == "id" || matches!(path.rsplit('.').next(), Some("reference" | "fullUrl")));
        let action = if linked {
            "token"
        } else {
            text(&self.policy["rules"][format!("{kind}.{path}")])
        };
        if action == "remove" {
            return false;
        }
        if let Some(a) = v.as_array_mut() {
            let empty = a.is_empty();
            a.retain_mut(|x| self.visit(x, kind, path));
            return empty || !a.is_empty();
        }
        if !action.is_empty() && !v.is_null() {
            let s = v
                .as_str()
                .map(String::from)
                .unwrap_or_else(|| v.to_string());
            let result = match action {
                "synthetic" => format!("Demo-{}", &self.token(&s)[..8]),
                "token" if linked && path == "id" => self.id(&s),
                "token" if linked => self.link(&s),
                "token" => self.token(&s),
                "shift" => {
                    let Some(days) = self.policy["shiftDays"]
                        .as_i64()
                        .filter(|d| *d != 0 && (-3650..=3650).contains(d))
                    else {
                        return false;
                    };
                    let Some(date) = s
                        .get(..10)
                        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
                    else {
                        return false;
                    };
                    if date.to_string() != s[..10]
                        || s.len() > 10 && chrono::DateTime::parse_from_rfc3339(&s).is_err()
                    {
                        return false;
                    }
                    let Some(date) = date
                        .checked_add_signed(Duration::days(days))
                        .filter(|d| (1..=9999).contains(&d.year()))
                    else {
                        return false;
                    };
                    format!("{date}{}", &s[10..])
                }
                _ => return false,
            };
            *v = json!(result);
            return true;
        }
        let resource = v["resourceType"].as_str().map(String::from);
        let (kind, path) = resource.as_deref().map(|t| (t, "")).unwrap_or((kind, path));
        if let Some(o) = v.as_object_mut() {
            let empty = o.is_empty();
            o.retain(|k, x| {
                let p = if path.is_empty() {
                    k.clone()
                } else {
                    format!("{path}.{k}")
                };
                self.visit(x, kind, &p)
            });
            return path.is_empty() || empty || !o.is_empty();
        }
        true
    }
}
pub fn mask(v: &mut Value, policy: &Value) -> Result<()> {
    if policy.is_null() {
        return Ok(());
    }
    let actions = policy["rules"].as_object().context("Invalid mask")?;
    ensure!(
        policy["linkIds"].is_boolean()
            && actions
                .values()
                .all(|x| matches!(text(x), "remove" | "token" | "shift" | "synthetic"))
    );
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|_| anyhow::anyhow!("Mask key"))?;
    ensure!(Mask { policy, key }.visit(v, "JSON", ""));
    Ok(())
}
