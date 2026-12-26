// One immutable snapshot per update. Lookups never wait for the network.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::Path,
    sync::RwLock,
    time::Duration,
};

const LIMIT: usize = 16 * 1024 * 1024;
const URL: &str = "https://radioid.net/static/dmrid.dat";
type Directory = HashMap<u32, String>;
static STATE: RwLock<(Option<Directory>, &str)> = RwLock::new((None, "loading"));

fn parse(data: &str) -> Option<Directory> {
    if data.len() > LIMIT || !data.ends_with('\n') {
        return None;
    }
    let mut map = Directory::new();
    let (mut cn, mut hk, mut invalid) = (0, 0, 0);
    for row in data.lines() {
        let mut fields = row.split(';');
        let id = fields.next()?.trim();
        let call = fields.next()?.trim();
        if !(5..=8).contains(&id.len())
            || !id.bytes().all(|b| b.is_ascii_digit())
            || !(3..=12).contains(&call.len())
            || !call.bytes().all(|b| b.is_ascii_alphanumeric())
            || !call.bytes().any(|b| b.is_ascii_alphabetic())
            || !call.bytes().any(|b| b.is_ascii_digit())
        {
            invalid += 1;
            continue;
        }
        if map
            .insert(id.parse().ok()?, call.to_ascii_uppercase())
            .is_some()
        {
            return None;
        }
        cn += usize::from(id.starts_with("460"));
        hk += usize::from(id.starts_with("454"));
    }
    // Reject error pages, partial dumps and missing regional coverage.
    (map.len() >= 250_000 && cn >= 5000 && hk >= 200 && invalid < map.len() / 100).then_some(map)
}

fn refresh(path: Option<&Path>, tag: &str, previous: usize) -> Result<&'static str, ()> {
    let mut req = ureq::get(URL)
        .timeout(Duration::from_secs(60))
        .set(
            "User-Agent",
            "HAM-Net-Checkin (https://github.com/54dashayu/ham-net-checkin)",
        )
        .set("Accept-Encoding", "identity");
    if !tag.is_empty() && tag.len() < 200 && tag.bytes().all(|c| c.is_ascii_graphic()) {
        req = req.set("If-None-Match", tag);
    }
    let response = req.call().map_err(|_| ())?;
    if response.status() == 304 && previous > 0 {
        return Ok("current");
    }
    if response.status() != 200 {
        return Err(());
    }
    let size = response
        .header("content-length")
        .and_then(|s| s.parse::<usize>().ok());
    let tag = response.header("etag").unwrap_or("").to_owned();
    let mut data = String::new();
    response
        .into_reader()
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut data)
        .map_err(|_| ())?;
    if size.is_some_and(|n| n != data.len()) {
        return Err(());
    }
    let map = parse(&data).ok_or(())?;
    if map.len() < previous * 95 / 100 {
        return Err(());
    }
    let saved = path.is_some_and(|file| save(file, &tag, &data).is_ok());
    STATE.write().unwrap().0 = Some(map);
    Ok(if saved { "current" } else { "memory" })
}

fn save(path: &Path, tag: &str, data: &str) -> std::io::Result<()> {
    let dir = path.parent().unwrap();
    fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    writeln!(temp, "{tag}")?;
    temp.write_all(data.as_bytes())?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(())
}

pub fn start() {
    let path = dirs::cache_dir().map(|d| d.join("net.bh1jss.ham-checkin.webview/dmr-v1.dat"));
    initialize(path.as_deref(), refresh);
}

fn initialize(
    path: Option<&Path>,
    update: impl FnOnce(Option<&Path>, &str, usize) -> Result<&'static str, ()>,
) {
    let mut tag = String::new();
    let mut previous = 0;
    if let Some(data) = path.as_ref().and_then(|p| fs::read_to_string(p).ok()) {
        if let Some((etag, rows)) = data.split_once('\n') {
            if let Some(map) = parse(rows) {
                previous = map.len();
                tag = etag.to_owned();
                *STATE.write().unwrap() = (Some(map), "checking");
            }
        }
    }
    let status = update(path, &tag, previous).unwrap_or(if previous > 0 {
        "cached"
    } else {
        "unavailable"
    });
    STATE.write().unwrap().1 = status;
}

pub fn lookup(body: &[u8]) -> Value {
    let ids = serde_json::from_slice::<Vec<String>>(body).unwrap_or_default();
    let state = STATE.read().unwrap();
    let mut matches = HashMap::new();
    if let Some(map) = &state.0 {
        for id in ids.into_iter().take(32) {
            if let Ok(n) = id.parse::<u32>() {
                if n.to_string() == id {
                    if let Some(call) = map.get(&n) {
                        matches.insert(id, call);
                    }
                }
            }
        }
    }
    json!({"status":state.1, "count":state.0.as_ref().map_or(0, Directory::len), "matches":matches})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_partial_or_invalid_data() {
        assert!(parse("<html>error</html>\n").is_none());
        assert!(parse("4601234;BH1ABC;\n").is_none());
        assert!(parse("4541234;VR2ABC;").is_none());
    }

    #[test]
    fn local_lookup_and_atomic_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("cache");
        save(&file, "old", "old").unwrap();
        save(&file, "new", "data").unwrap();
        assert_eq!(fs::read_to_string(file).unwrap(), "new\ndata");
        *STATE.write().unwrap() = (
            Some(HashMap::from([
                (4601234, "BH1ABC".into()),
                (4541234, "VR2ABC".into()),
            ])),
            "cached",
        );
        let result = lookup(br#"["4601234","4541234","0000000"]"#);
        assert_eq!(
            result["matches"],
            json!({"4601234":"BH1ABC","4541234":"VR2ABC"})
        );
    }

    #[test]
    #[ignore = "live RadioID download into a temporary directory"]
    fn live_refresh() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("cache");
        assert_eq!(refresh(Some(&file), "", 0), Ok("current"));
        let data = fs::read_to_string(&file).unwrap();
        let (tag, rows) = data.split_once('\n').unwrap();
        let map = parse(rows).unwrap();
        println!(
            "{} valid records, 460: {}, 454: {}",
            map.len(),
            map.keys()
                .filter(|n| n.to_string().starts_with("460"))
                .count(),
            map.keys()
                .filter(|n| n.to_string().starts_with("454"))
                .count()
        );
        assert!(!tag.is_empty());
        assert_eq!(refresh(Some(&file), tag, map.len()), Ok("current"));
        assert!(fs::read_to_string(&file).unwrap() == data);
        *STATE.write().unwrap() = (None, "loading");
        initialize(Some(&file), |_, cached_tag, count| {
            assert_eq!(cached_tag, tag);
            assert_eq!(count, map.len());
            Err(())
        });
        for prefix in ["460", "454"] {
            let (id, call) = map
                .iter()
                .find(|(id, _)| id.to_string().starts_with(prefix))
                .unwrap();
            let result = lookup(json!([id.to_string()]).to_string().as_bytes());
            assert_eq!(result["status"], "cached");
            assert_eq!(result["matches"][id.to_string()], *call);
        }
    }
}
