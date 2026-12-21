// SPDX-License-Identifier: Apache-2.0
//! Keep the previous listener and configuration until all replacements are
//! confirmed. Never let a concurrent gateway lookup see a partial replacement.
use super::{management::SERVICE, GatewayConfig};
use std::{collections::HashMap, sync::RwLock};

pub(super) static KEYRING: RwLock<()> = RwLock::new(());

pub(super) enum Failure {
    Unchanged(&'static str),
    Inconsistent,
}

pub(super) fn install(
    config: &GatewayConfig,
    keys: &HashMap<String, String>,
    authorized: impl Fn() -> bool,
) -> Result<(), Failure> {
    apply(
        config,
        keys,
        authorized,
        |account| crate::credentials::get_secret(SERVICE, account).map_err(|_| ()),
        |account, value| {
            match value {
                Some(key) => crate::credentials::set_secret(SERVICE, account, key),
                None => crate::credentials::delete_secret(SERVICE, account),
            }
            .map_err(|_| ())
        },
    )
}

fn apply(
    config: &GatewayConfig,
    keys: &HashMap<String, String>,
    authorized: impl Fn() -> bool,
    read: impl Fn(&str) -> Result<Option<String>, ()>,
    write: impl Fn(&str, Option<&str>) -> Result<(), ()>,
) -> Result<(), Failure> {
    use Failure::*;
    let mut changes = Vec::new();
    for c in &config.connections {
        let account = c.account().map_err(|_| Unchanged("连接无效"))?;
        let before = read(&account).map_err(|_| Unchanged("无法核实已保存的系统凭据"))?;
        match keys.get(&c.id) {
            None if before.is_none() => return Err(Unchanged("缺少系统凭据")),
            Some(key) if before.as_ref() != Some(key) => {
                changes.push((account, before, key.as_str()))
            }
            _ => {}
        }
    }
    let mut touched = 0;
    for (account, before, key) in &changes {
        if !authorized() || read(account).as_ref() != Ok(before) {
            break;
        }
        // A failing platform call may have written its value before returning.
        touched += 1;
        if write(account, Some(key)).is_err()
            || read(account).ok().flatten().as_deref() != Some(*key)
        {
            return rollback(&changes[..touched], &read, &write);
        }
    }
    if touched != changes.len() || !authorized() {
        return rollback(&changes[..touched], &read, &write);
    }
    Ok(())
}

fn rollback(
    changes: &[(String, Option<String>, &str)],
    read: &impl Fn(&str) -> Result<Option<String>, ()>,
    write: &impl Fn(&str, Option<&str>) -> Result<(), ()>,
) -> Result<(), Failure> {
    let mut restored = true;
    for (account, before, key) in changes.iter().rev() {
        let value = read(account);
        if value.as_ref() == Ok(before) {
            continue;
        }
        // Do not overwrite an unrelated edit in the OS credential store.
        restored &= value.ok().flatten().as_deref() == Some(*key)
            && write(account, before.as_deref()).is_ok()
            && read(account).as_ref() == Ok(before);
    }
    Err(if restored {
        Failure::Unchanged("系统凭据未更新，原配置已保留")
    } else {
        Failure::Inconsistent
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    #[test]
    fn missing_or_failed_second_key_never_leaves_first_changed() {
        let cfg = super::super::tests::fixture();
        let first = cfg.connections[0].account().unwrap();
        let second = cfg.connections[1].account().unwrap();
        let original = HashMap::from([(first.clone(), "old".to_string())]);
        let store = RefCell::new(original.clone());
        let mut keys = HashMap::from([("a".into(), "new".into())]);
        let read = |id: &str| Ok(store.borrow().get(id).cloned());
        assert!(matches!(
            apply(
                &cfg,
                &keys,
                || true,
                read,
                |_, _| panic!("preflight must not write")
            ),
            Err(Failure::Unchanged(_))
        ));
        keys.insert("b".into(), "new2".into());
        let attempt = apply(
            &cfg,
            &keys,
            || true,
            read,
            |id, v| {
                if let Some(key) = v {
                    store.borrow_mut().insert(id.into(), key.into());
                    if id == second {
                        return Err(());
                    }
                } else {
                    store.borrow_mut().remove(id);
                }
                Ok(())
            },
        );
        assert!(matches!(attempt, Err(Failure::Unchanged(_))));
        assert_eq!(*store.borrow(), original);
        let attempt = apply(
            &cfg,
            &keys,
            || true,
            read,
            |id, _| {
                store.borrow_mut().insert(id.into(), "external".into());
                Err(())
            },
        );
        assert!(matches!(attempt, Err(Failure::Inconsistent)));
        assert_eq!(store.borrow()[&first], "external");
    }
}
