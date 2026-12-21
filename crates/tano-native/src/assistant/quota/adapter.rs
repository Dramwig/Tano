// SPDX-License-Identifier: Apache-2.0
use super::{item, number, Config, Item, Value};

pub type Formats = std::collections::BTreeMap<String, Vec<String>>;

// Each slot is a numeric projection of an already authorized response. Never
// interpret caller-supplied paths and never let an adapter choose a request.
pub(super) fn decode(
    mode: &str,
    v: &Value,
    config: Option<&Config>,
    formats: Option<&Formats>,
) -> Result<Vec<Item>, String> {
    if v.get("success").and_then(Value::as_bool) == Some(false)
        || v.get("isValid").and_then(Value::as_bool) == Some(false)
    {
        return Err("服务商拒绝额度查询，请检查账号和密钥".into());
    }
    let defaults: &[&str] = match mode {
        "generic" => &["remaining", "quotaRemaining", "balance"],
        "sub2api" => &["remaining", "subscription"],
        "deepseek" => &["balanceInfo"],
        "newapi" => &["newApiQuota"],
        "siliconflow" => &["totalBalance"],
        "openrouter" => &["keyLimit"],
        "codex" => &["primaryWindow", "secondaryWindow", "creditBalance"],
        "claude" => &["fiveHour", "sevenDay", "sonnet", "opus"],
        _ => &["custom"],
    };
    if !defaults.contains(&"custom") {
        if let Some(keys) = formats
            .filter(|f| f.len() <= 8)
            .and_then(|f| f.get(mode))
            .filter(|keys| !keys.is_empty() && keys.len() <= 6)
        {
            let slots = keys.iter().map(String::as_str).collect::<Vec<_>>();
            if let Ok(items) = project(mode, v, config, &slots) {
                return Ok(items);
            }
        }
    }
    project(mode, v, config, defaults)
}

fn project(
    mode: &str,
    v: &Value,
    config: Option<&Config>,
    keys: &[&str],
) -> Result<Vec<Item>, String> {
    let mut used_slots = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    let mut balance_seen = false;
    for &key in keys {
        if !used_slots.insert(key) {
            return Err("额度规则无效".into());
        }

        let window = match (mode, key) {
            ("codex", "primaryWindow") => {
                Some(("主额度窗口", "/rate_limit/primary_window", "/used_percent"))
            }
            ("codex", "secondaryWindow") => Some((
                "次额度窗口",
                "/rate_limit/secondary_window",
                "/used_percent",
            )),
            ("claude", "fiveHour") => Some(("5 小时", "/five_hour", "/utilization")),
            ("claude", "sevenDay") => Some(("7 天", "/seven_day", "/utilization")),
            ("claude", "sonnet") => Some(("Sonnet 7 天", "/seven_day_sonnet", "/utilization")),
            ("claude", "opus") => Some(("Opus 7 天", "/seven_day_opus", "/utilization")),
            _ => None,
        };
        if let Some((label, path, field)) = window {
            if let Some(w) = v.pointer(path) {
                if let Some(used) = number(w, field) {
                    let reset = w["resets_at"]
                        .as_str()
                        .map(str::to_owned)
                        .or_else(|| w["reset_at"].as_i64().map(|x| x.to_string()));
                    out.extend(item(
                        label,
                        Some((100.0 - used).max(0.0)),
                        Some(used),
                        Some(100.0),
                        "%",
                        reset,
                    ));
                }
            }
            continue;
        }
        if (mode, key) == ("codex", "creditBalance") {
            out.extend(item(
                "额外积分",
                number(v, "/credits/balance"),
                None,
                None,
                "credits",
                None,
            ));
            continue;
        }
        if (mode, key) == ("sub2api", "subscription") {
            for (label, period) in [
                ("每日额度", "daily"),
                ("每周额度", "weekly"),
                ("每月额度", "monthly"),
            ] {
                let used = number(v, &format!("/subscription/{period}_usage_usd"));
                let total = number(v, &format!("/subscription/{period}_limit_usd"));
                out.extend(item(
                    label,
                    used.zip(total).map(|(u, t)| (t - u).max(0.0)),
                    used,
                    total,
                    "USD",
                    None,
                ));
            }
            continue;
        }
        let (path, unit) = match (mode, key) {
            (_, "custom") if mode == "custom" || mode == "official" => (
                config
                    .and_then(|c| c.remaining_path.as_deref())
                    .unwrap_or(""),
                config.and_then(|c| c.unit.as_deref()).unwrap_or(""),
            ),
            ("generic" | "sub2api", "remaining") => ("/remaining", "USD"),
            ("generic" | "sub2api", "dataRemaining") => ("/data/remaining", "USD"),
            ("generic", "quotaRemaining") => ("/quota/remaining", "USD"),
            ("generic", "balance") => ("/balance", "USD"),
            ("generic", "dataBalance") => ("/data/balance", "USD"),
            ("deepseek", "balanceInfo") => (
                "/balance_infos/0/total_balance",
                v.pointer("/balance_infos/0/currency")
                    .and_then(Value::as_str)
                    .unwrap_or("CNY"),
            ),
            ("deepseek" | "siliconflow", "totalBalance") => ("/data/totalBalance", "CNY"),
            ("siliconflow", "dataBalance") => ("/data/balance", "CNY"),
            ("newapi", "newApiQuota") => ("/data/quota", "USD"),
            ("openrouter", "keyLimit") => ("/data/limit_remaining", "USD"),
            ("openrouter", "credits") => ("/data/total_credits", "USD"),
            _ => return Err("额度规则无效".into()),
        };
        if balance_seen {
            continue;
        }
        let mut remaining = number(v, path);
        let (used, total) = match key {
            "newApiQuota" => {
                let used = number(v, "/data/used_quota").map(|n| n / 500000.0);
                remaining = remaining.map(|n| n / 500000.0);
                (used, remaining.zip(used).map(|(r, u)| r + u))
            }
            "keyLimit" => (number(v, "/data/usage"), number(v, "/data/limit")),
            "credits" => {
                let used = number(v, "/data/total_usage");
                let total = remaining;
                remaining = total.zip(used).map(|(t, u)| (t - u).max(0.0));
                (used, total)
            }
            _ => (
                config
                    .and_then(|c| c.used_path.as_deref())
                    .and_then(|p| number(v, p)),
                config
                    .and_then(|c| c.total_path.as_deref())
                    .and_then(|p| number(v, p)),
            ),
        };
        if remaining.is_none() && mode == "generic" && Some(&key) != keys.last() {
            continue;
        }
        if let Some(entry) = item("账户额度", remaining, used, total, unit, None) {
            out.push(entry);
            balance_seen = true;
        }
    }
    if out.is_empty() {
        Err("接口未返回可识别的额度；请检查查询方式和字段映射".into())
    } else {
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn replacement_only_interprets_allowed_balances() {
        let rules: Formats = serde_json::from_value(json!({"generic":["dataBalance"],"openrouter":["credits"],"claude":["fiveHour"],"codex":["creditBalance"]})).unwrap();
        let v = json!({"data":{"balance":"8.75"}});
        assert!(decode("generic", &v, None, None).is_err());
        assert_eq!(
            decode("generic", &v, None, Some(&rules)).unwrap()[0].remaining,
            Some(8.75)
        );
        assert!(decode(
            "generic",
            &json!({"success":false,"data":{"balance":5}}),
            None,
            Some(&rules)
        )
        .is_err());
        assert!(decode(
            "generic",
            &json!({"data":{"balance":"NaN"}}),
            None,
            Some(&rules)
        )
        .is_err());
        assert_eq!(
            decode(
                "openrouter",
                &json!({"data":{"total_credits":10,"total_usage":4}}),
                None,
                Some(&rules)
            )
            .unwrap()[0]
                .remaining,
            Some(6.0)
        );
        assert_eq!(
            decode(
                "claude",
                &json!({"five_hour":{"utilization":25}}),
                None,
                Some(&rules)
            )
            .unwrap()[0]
                .remaining,
            Some(75.0)
        );
        assert_eq!(
            decode(
                "codex",
                &json!({"credits":{"balance":8}}),
                None,
                Some(&rules)
            )
            .unwrap()[0]
                .remaining,
            Some(8.0)
        );
        for key in ["/token", "token", "credits", "primaryWindow"] {
            let bad: Formats = serde_json::from_value(json!({"generic":[key]})).unwrap();
            assert!(decode(
                "generic",
                &json!({"token":123,"data":{"total_credits":123}}),
                None,
                Some(&bad)
            )
            .is_err());
        }
    }
}
