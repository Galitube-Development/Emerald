//! The server's side of the web app (<https://app.getemerald.de>): Emerald in a browser.
//!
//! The page itself comes from getemerald.de and holds nothing. Someone types their server's
//! address there, the page asks `GET /web` whether an Emerald server answers, and they sign in
//! with the server token or a one-time code (`POST /web/login`). From then on the browser talks
//! to this server only. It downloads the list of notes and the note being read; searching,
//! links and tags are worked out here (`POST /web/<command>`), so no copy of the vault ends up
//! in the browser.
//!
//! Signing in gives the browser a session key, never the server token. A session opens notes
//! through this file's commands and hears about changes; it can't pair devices, share notes or
//! see who has access, so a stolen one gives no lasting way in. Unless "Stay signed in" was
//! picked it lives in memory only. Kept ones are in `.emerald/web-sessions.json`, as hashes,
//! and count only under the server token they were made with, like the list in [`access`].
use super::{
    access::{self, Access},
    atomic, bad, bearer, digest,
    local::Local,
    notes, vault_name, ErrResp, Scope, Vault,
};
use axum::{
    extract::{Path as UrlPath, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, path::Path, sync::Mutex};

/// Where the web app is. Pages from anywhere else can't read this server's answers.
pub const WEB_APP: &str = "https://app.getemerald.de";
const HOUR: u64 = 60 * 60;
const DAY: u64 = 24 * HOUR;

/// Someone who may use only some vaults, signed in in a browser.
#[derive(Serialize, Deserialize, Clone)]
struct Guest {
    name: String,
    vaults: Vec<String>,
    /// Their entry in the access list, when they signed in with their token: what that entry
    /// opens counts, and removing it signs them out. A code used here makes no entry.
    #[serde(default)]
    access: Option<String>,
}
#[derive(Serialize, Deserialize, Clone)]
struct Session {
    id: String,
    /// Hash of the key the browser sends.
    key: String,
    /// Hash of the server token this was made under.
    owner: String,
    guest: Option<Guest>,
    browser: String,
    /// Seconds since 1970.
    created: u64,
    seen: u64,
    #[serde(skip)]
    kept: bool,
}
impl Session {
    /// A page that is open asks for changes every 25 seconds, so an hour of silence means it
    /// was closed.
    fn alive(&self, now: u64) -> bool {
        let idle = now.saturating_sub(self.seen);
        if self.kept {
            idle < 30 * DAY
        } else {
            idle < HOUR && now.saturating_sub(self.created) < DAY
        }
    }
}
/// Where the web app is.
pub const APP: &str = "https://app.getemerald.de";
/// A signed-in browser, as the server lists it to the owner.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Browser {
    pub id: String,
    /// The name of a person with access to only some vaults; `None` for the owner.
    pub name: Option<String>,
    /// What the browser calls itself, such as "Firefox on Windows".
    pub browser: String,
    /// Whether it stays signed in after the page is closed.
    pub kept: bool,
    /// Seconds since 1970.
    pub created: u64,
    pub seen: u64,
}
/// The sessions of one server, and which other page may use it.
#[derive(Default)]
pub struct Web {
    /// One more origin next to [`WEB_APP`], for a web app someone hosts themselves.
    origin: Option<String>,
    live: Mutex<Vec<Session>>,
    /// Held while the file of kept sessions is read or changed.
    file: Mutex<()>,
}
impl Web {
    pub fn with_origin(origin: &str) -> anyhow::Result<Self> {
        let o = origin.trim().trim_end_matches('/');
        let host = o.strip_prefix("https://").or_else(|| o.strip_prefix("http://"));
        anyhow::ensure!(
            host.is_some_and(|h| !h.is_empty() && !h.contains(['/', '*', ' ', ','])),
            "The web origin is the address of one page without a path, such as https://notes.example.org"
        );
        Ok(Self { origin: Some(o.to_owned()), ..Default::default() })
    }
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}
fn store(root: &Path) -> std::path::PathBuf {
    root.join(".emerald").join("web-sessions.json")
}
/// The kept sessions that still count. A list that can't be read is an error, so saving never
/// replaces it with an empty one, and a passing problem doesn't look like being signed out.
fn load(v: &Vault, now: u64) -> Result<Vec<Session>, ErrResp> {
    let broken = |e: String| (StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't read the list of signed-in browsers: {e}"));
    let mut all: Vec<Session> = match fs::read(store(&v.root)) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| broken(e.to_string()))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(broken(e.to_string())),
    };
    let owner = digest(v.token.as_bytes());
    all.iter_mut().for_each(|s| s.kept = true);
    all.retain(|s| s.owner == owner && s.alive(now));
    Ok(all)
}
fn save(v: &Vault, all: &[Session]) -> Result<(), ErrResp> {
    atomic(&store(&v.root), &serde_json::to_vec_pretty(all).map_err(bad)?).map_err(bad)
}
/// The session a request belongs to and what it opens, or 401.
fn session(v: &Vault, h: &HeaderMap) -> Result<(Session, Access), ErrResp> {
    let gone = || (StatusCode::UNAUTHORIZED, "You are signed out. Sign in again".to_owned());
    let key = digest(bearer(h).ok_or_else(gone)?.as_bytes());
    let now = now();
    let live = {
        let mut live = v.web.live.lock().unwrap();
        live.retain(|s| s.alive(now));
        live.iter_mut().find(|s| s.key == key).map(|s| {
            s.seen = now;
            s.clone()
        })
    };
    let s = match live {
        Some(s) => s,
        None => {
            let _g = v.web.file.lock().unwrap();
            let mut all = load(v, now)?;
            let s = all.iter_mut().find(|s| s.key == key).ok_or_else(gone)?;
            // Often enough to count the 30 days, without writing on every request.
            let old = now.saturating_sub(s.seen) >= HOUR;
            s.seen = now;
            let s = s.clone();
            if old {
                save(v, &all)?;
            }
            s
        }
    };
    let who = match &s.guest {
        None => Access::Owner,
        Some(Guest { access: Some(id), .. }) => Access::Guest(access::vaults_of(v, id)?.ok_or_else(gone)?),
        Some(g) => Access::Guest(g.vaults.clone()),
    };
    Ok((s, who))
}
/// Let a browser's session listen for changes in a vault it opens.
pub(crate) fn check_vault(v: &Vault, h: &HeaderMap, s: &Scope) -> Result<(), ErrResp> {
    let (_, who) = session(v, h)?;
    opens(&who, &s.key()?)
}
fn opens(who: &Access, vault: &str) -> Result<(), ErrResp> {
    if who.opens(vault) {
        Ok(())
    } else {
        Err((StatusCode::FORBIDDEN, "This vault isn't shared with you".into()))
    }
}

/// `GET /web`: tells the web app, without signing in, that this is an Emerald server it can use.
pub(crate) async fn hello() -> Json<Value> {
    Json(json!({ "app": "emerald-server", "web": 1 }))
}
#[derive(Deserialize)]
pub(crate) struct Login {
    #[serde(default)]
    token: String,
    #[serde(default)]
    code: String,
    /// "Stay signed in on this device".
    #[serde(default)]
    stay: bool,
    #[serde(default)]
    browser: String,
}
/// `POST /web/login` with `{"token": …}` or `{"code": …}`: a session key and the vaults it opens.
pub(crate) async fn login(State(v): State<Vault>, Json(l): Json<Login>) -> Result<Json<Value>, ErrResp> {
    blocking(move || sign_in(&v, l)).await
}
fn sign_in(v: &Vault, l: Login) -> Result<Value, ErrResp> {
    let no = |why: &str| (StatusCode::FORBIDDEN, why.to_owned());
    let guest = if l.code.trim().is_empty() {
        match access::holder(v, l.token.trim())? {
            Some(None) => None,
            Some(Some(g)) => Some(Guest { name: g.name, vaults: g.vaults, access: Some(g.id) }),
            None => return Err(no("That token isn't right")),
        }
    } else {
        match v.pairing.redeem(&l.code) {
            Some(access::Pass::Full) => None,
            Some(access::Pass::Vaults { name, vaults }) => Some(Guest { name, vaults, access: None }),
            None => return Err(no("That PIN is wrong, used or expired. Make a new one and try again")),
        }
    };
    let key = hex::encode(rand::random::<[u8; 32]>());
    let now = now();
    let s = Session {
        id: hex::encode(rand::random::<[u8; 8]>()),
        key: digest(key.as_bytes()),
        owner: digest(v.token.as_bytes()),
        browser: l.browser.trim().chars().filter(|c| !c.is_control()).take(80).collect(),
        created: now,
        seen: now,
        kept: l.stay,
        guest,
    };
    let who = s.guest.as_ref().map_or(Access::Owner, |g| Access::Guest(g.vaults.clone()));
    let mut answer = overview(v, &s, &who)?;
    if l.stay {
        let _g = v.web.file.lock().unwrap();
        let mut all = load(v, now)?;
        all.push(s);
        save(v, &all)?;
    } else {
        v.web.live.lock().unwrap().push(s);
    }
    answer["session"] = key.into();
    Ok(answer)
}
/// End the sessions `which` picks.
fn end(v: &Vault, which: impl Fn(&Session) -> bool) -> Result<(), ErrResp> {
    v.web.live.lock().unwrap().retain(|s| !which(s));
    let _g = v.web.file.lock().unwrap();
    let mut all = load(v, now())?;
    let before = all.len();
    all.retain(|s| !which(s));
    if all.len() < before {
        save(v, &all)?;
    }
    Ok(())
}
/// `GET /web/sessions`: the signed-in browsers, for the owner's apps. Needs the server token.
pub(crate) async fn sessions(State(v): State<Vault>, h: HeaderMap) -> Result<Json<Vec<Browser>>, ErrResp> {
    access::check_owner(&v, &h)?;
    let now = now();
    let mut all: Vec<Session> = v.web.live.lock().unwrap().iter().filter(|s| s.alive(now)).cloned().collect();
    {
        let _g = v.web.file.lock().unwrap();
        all.extend(load(&v, now)?);
    }
    all.sort_by_key(|s| std::cmp::Reverse(s.seen));
    Ok(Json(all.into_iter().map(|s| Browser { id: s.id, name: s.guest.map(|g| g.name), browser: s.browser, kept: s.kept, created: s.created, seen: s.seen }).collect()))
}
/// `DELETE /web/sessions/{id}`: sign a browser out. One that is gone already is fine.
pub(crate) async fn remove(State(v): State<Vault>, h: HeaderMap, UrlPath(id): UrlPath<String>) -> Result<StatusCode, ErrResp> {
    access::check_owner(&v, &h)?;
    end(&v, |s| s.id == id)?;
    Ok(StatusCode::NO_CONTENT)
}

/// What a session opens: `{owner, name, kept, version, vaults: [{name, notes}]}`.
fn overview(v: &Vault, s: &Session, who: &Access) -> Result<Value, ErrResp> {
    let count = |name: &str| -> Result<Value, ErrResp> {
        let notes = vault(v, name)?.tree().map_or(0, |t| t.files.len());
        Ok(json!({ "name": name, "notes": notes }))
    };
    let mut vaults = Vec::new();
    if who.opens("") {
        vaults.push(count("")?);
    }
    for n in super::named_vaults(v, who)? {
        vaults.push(count(&n)?);
    }
    Ok(json!({ "owner": s.guest.is_none(), "name": s.guest.as_ref().map(|g| &g.name), "kept": s.kept, "version": env!("CARGO_PKG_VERSION"), "vaults": vaults }))
}
/// The files of one vault (`""` is the main vault).
fn vault(v: &Vault, name: &str) -> Result<Local, ErrResp> {
    let scope = scope(name);
    Ok(Local::on_server(scope.root(v)?, name.is_empty()))
}
fn scope(name: &str) -> Scope {
    if name.is_empty() {
        Scope::Main
    } else {
        Scope::Named(name.to_owned())
    }
}
/// Reading a vault and waiting for its lock must not hold up the server's other requests.
async fn blocking(f: impl FnOnce() -> Result<Value, ErrResp> + Send + 'static) -> Result<Json<Value>, ErrResp> {
    tokio::task::spawn_blocking(f).await.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?.map(Json)
}

/// The arguments of every command; each uses a few of them.
#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Args {
    /// The server's name for the vault; `""` is the main vault.
    vault: String,
    path: String,
    /// New text of a note, and the hash of the version it was made from (`""`: a new note).
    text: String,
    base: String,
    from: String,
    to: String,
    folder: String,
    /// A file name in the trash.
    file: String,
    query: String,
    target: String,
    /// The browser's date, `2026-12-02`: the server may be in another time zone.
    date: String,
}
/// `POST /web/{command}` with a JSON body: what the web app does with notes.
pub(crate) async fn run(State(v): State<Vault>, h: HeaderMap, UrlPath(command): UrlPath<String>, Json(a): Json<Args>) -> Result<Json<Value>, ErrResp> {
    blocking(move || command_on(&v, &h, &command, a)).await
}
fn command_on(v: &Vault, h: &HeaderMap, command: &str, a: Args) -> Result<Value, ErrResp> {
    let (s, who) = session(v, h)?;
    match command {
        "vaults" => return overview(v, &s, &who),
        "logout" => {
            end(v, |x| x.id == s.id)?;
            return Ok(Value::Null);
        }
        _ => {}
    }
    let key = if a.vault.is_empty() { "" } else { vault_name(&a.vault).map_err(bad)? };
    opens(&who, key)?;
    let l = vault(v, key)?;
    // A vault nobody has written to yet is simply empty.
    if !l.root.exists() {
        fs::create_dir_all(&l.root).map_err(bad)?;
    }
    // Reading takes no lock: every file is replaced in one step, so it is whole at any time.
    if let Some(answer) = look(&l, command, &a) {
        return answer.map_err(bad);
    }
    let _g = v.lock.lock().unwrap();
    let answer = change(&l, command, &a)?;
    // Other devices hear about it right away, like after an upload.
    v.feed.bump(key);
    Ok(answer)
}
fn value(x: impl Serialize) -> anyhow::Result<Value> {
    Ok(serde_json::to_value(x)?)
}
/// The commands that only read; `None` for any other.
fn look(l: &Local, command: &str, a: &Args) -> Option<anyhow::Result<Value>> {
    let run = || -> anyhow::Result<Value> {
        match command {
            "tree" => value(l.tree()?),
            "index" => value(l.index()?),
            "meta" => value(l.meta(&a.path)?),
            "read" => {
                let bytes = l.bytes(&a.path)?;
                let hash = bytes.as_deref().map(digest).unwrap_or_default();
                // Opening it anyway would replace the odd characters for good on the next save.
                let text = String::from_utf8(bytes.unwrap_or_default()).map_err(|_| anyhow::anyhow!("This note isn't saved as UTF-8 text, so it can't be opened here"))?;
                value(json!({ "text": text, "hash": hash }))
            }
            "exists" => value(l.exists(&a.path)),
            "backlinks" => value(l.backlinks(&a.path)?),
            "outline" => value(l.outline(&a.path)?),
            "resolve" => value(l.resolve(&a.from, &a.target)?),
            "search" => value(l.search(&a.query)?),
            _ => value(l.trash_list()?),
        }
    };
    matches!(command, "tree" | "index" | "meta" | "read" | "exists" | "backlinks" | "outline" | "resolve" | "search" | "trash_list").then(run)
}
/// The commands that change the vault. Its lock is held.
fn change(l: &Local, command: &str, a: &Args) -> Result<Value, ErrResp> {
    match command {
        "write" => write(l, a).map_err(bad),
        "create" => l.create_note(&a.folder).and_then(value).map_err(bad),
        "create_folder" => l.create_folder(&a.path).and_then(value).map_err(bad),
        "rename" => l.rename(&a.from, &a.to).and_then(value).map_err(bad),
        "duplicate" => l.duplicate(&a.path).and_then(value).map_err(bad),
        "trash" => l.trash(&a.path).and_then(value).map_err(bad),
        "trash_restore" => l.restore(&a.file).and_then(value).map_err(bad),
        "trash_delete" => l.delete_forever(&a.file).and_then(value).map_err(bad),
        "trash_empty" => l.empty_trash().and_then(value).map_err(bad),
        "daily" => {
            let day = chrono::NaiveDate::parse_from_str(&a.date, "%Y-%m-%d").map_err(|_| bad("Invalid date"))?;
            l.daily(day).and_then(value).map_err(bad)
        }
        "conflict_resolve" => {
            // The merged text was made from the note as it was read; don't undo a newer change.
            let original = notes::conflict_original(&a.path).ok_or_else(|| bad("That isn't a conflict copy"))?;
            let hash = l.bytes(&original).map_err(bad)?.as_deref().map(digest).unwrap_or_default();
            if hash != a.base {
                return Err((StatusCode::CONFLICT, "The note changed in the meantime. Compare the two versions again".into()));
            }
            l.resolve_conflict(&a.path, &a.text).and_then(value).map_err(bad)
        }
        _ => Err((StatusCode::NOT_FOUND, "This server doesn't know that command. Update emerald-server".into())),
    }
}
/// Save a note made from the version `base`. When another device changed it in between, that
/// version stays and this text is kept next to it as a conflict copy, as sync does.
///
/// Answers `{hash, conflict, stale}`: the hash of what the note holds now, the conflict copy
/// if one was made, and whether the note holds something else than the text sent.
fn write(l: &Local, a: &Args) -> anyhow::Result<Value> {
    let there = l.bytes(&a.path)?;
    let mine = a.text.as_bytes();
    let hash = there.as_deref().map(digest).unwrap_or_default();
    let newer = match &there {
        // Deleted elsewhere while it was being written: writing it again loses nothing.
        None => false,
        Some(t) => t != mine && hash != a.base,
    };
    if !newer {
        l.write(&a.path, &a.text)?;
        return value(json!({ "hash": digest(mine), "conflict": null, "stale": false }));
    }
    // An empty text is nothing to keep.
    let copy = (!a.text.trim().is_empty()).then(|| format!("{}-conflict-{:016x}.md", a.path.trim_end_matches(".md"), rand::random::<u64>()));
    if let Some(c) = &copy {
        l.write(c, &a.text)?;
    }
    value(json!({ "hash": hash, "conflict": copy, "stale": true }))
}

/// Whether the web app may read the answer to this path: its own commands, and the changes of
/// a vault. The list of signed-in browsers is for the desktop and Android app.
fn for_browsers(path: &str) -> bool {
    let changes = |p: &str| p == "/changes" || p.strip_prefix("/vaults/").and_then(|r| r.split_once('/')).is_some_and(|(_, r)| r == "changes");
    path == "/web" || (path.starts_with("/web/") && path != "/web/sessions" && !path.starts_with("/web/sessions/")) || changes(path)
}
/// Lets the web app's page read this server's answers, errors included: without the headers a
/// browser would report an ended session as "no connection". No other page can read them.
pub(crate) async fn cors(State(v): State<Vault>, req: Request, next: Next) -> Response {
    if !for_browsers(req.uri().path()) {
        return next.run(req).await;
    }
    let origin = req.headers().get(header::ORIGIN).cloned().filter(|o| o.as_bytes() == WEB_APP.as_bytes() || v.web.origin.as_deref().is_some_and(|x| o.as_bytes() == x.as_bytes()));
    // A browser asks first whether it may send the sign-in along.
    let asking = req.method() == Method::OPTIONS && req.headers().contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    let mut r = if asking { StatusCode::NO_CONTENT.into_response() } else { next.run(req).await };
    let h = r.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.append(header::VARY, HeaderValue::from_static("Origin"));
    if let Some(o) = origin {
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, o);
        if asking {
            h.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST"));
            h.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("authorization, content-type"));
            h.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
        }
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::blocking::{Client, Response as Answer};
    use reqwest::StatusCode as Code;

    struct Server {
        dir: tempfile::TempDir,
        token: String,
        url: String,
        vault: Vault,
        c: Client,
    }
    fn listen(v: Vault) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        std::thread::spawn(move || {
            tokio::runtime::Runtime::new().unwrap().block_on(async move {
                axum::serve(tokio::net::TcpListener::from_std(listener).unwrap(), crate::server(v)).await.unwrap();
            })
        });
        format!("http://127.0.0.1:{port}")
    }
    impl Server {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            for (n, t) in [("Main.md", "main #home"), ("Vaults/Team/Plan.md", "# Plan\nShip it #work"), ("Vaults/Private/Diary.md", "secret")] {
                atomic(&dir.path().join(n), t.as_bytes()).unwrap();
            }
            Self::on(dir, "t".repeat(40))
        }
        /// The same folder served again, like after a restart.
        fn on(dir: tempfile::TempDir, token: String) -> Self {
            let vault = Vault::new(dir.path().to_owned(), token.clone()).unwrap();
            Self { url: listen(vault.clone()), dir, token, vault, c: Client::new() }
        }
        fn login(&self, body: Value) -> Answer {
            self.c.post(format!("{}/web/login", self.url)).json(&body).send().unwrap()
        }
        fn session(&self, body: Value) -> String {
            let r = self.login(body);
            assert_eq!(r.status(), Code::OK);
            r.json::<Value>().unwrap()["session"].as_str().unwrap().to_owned()
        }
        fn send(&self, session: &str, command: &str, body: Value) -> Answer {
            self.c.post(format!("{}/web/{command}", self.url)).bearer_auth(session).json(&body).send().unwrap()
        }
        fn ok(&self, session: &str, command: &str, body: Value) -> Value {
            let r = self.send(session, command, body);
            let code = r.status();
            let text = r.text().unwrap();
            assert_eq!(code, Code::OK, "{command}: {text}");
            serde_json::from_str(&text).unwrap()
        }
        fn guest(&self, vaults: &[&str]) -> String {
            self.vault.pairing.issue_for(access::Pass::Vaults { name: "Anna".into(), vaults: vaults.iter().map(|s| s.to_string()).collect() })
        }
        fn file(&self, name: &str) -> String {
            fs::read_to_string(self.dir.path().join(name)).unwrap_or_default()
        }
        fn browsers(&self) -> Vec<Browser> {
            self.c.get(format!("{}/web/sessions", self.url)).bearer_auth(&self.token).send().unwrap().json().unwrap()
        }
    }
    fn names(v: &Value) -> Vec<&str> {
        v["vaults"].as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap()).collect()
    }

    #[test]
    fn signing_in_gives_a_session_and_never_the_server_token() {
        let s = Server::new();
        let hello: Value = reqwest::blocking::get(format!("{}/web", s.url)).unwrap().json().unwrap();
        assert_eq!(hello, json!({ "app": "emerald-server", "web": 1 }));

        for body in [json!({ "token": s.token }), json!({ "code": s.vault.pairing.issue() })] {
            let text = s.login(body).text().unwrap();
            assert!(!text.contains(&s.token), "{text}");
            let r: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(names(&r), ["", "Private", "Team"]);
            assert_eq!(r["owner"], true);
            let all = s.ok(r["session"].as_str().unwrap(), "vaults", json!({}));
            assert_eq!(all["vaults"][2], json!({ "name": "Team", "notes": 1 }));
            assert!(!all.to_string().contains(&s.token));
        }
        // A code works once, and nothing else gets in.
        let code = s.vault.pairing.issue();
        s.session(json!({ "code": code }));
        for body in [json!({ "code": code }), json!({ "code": "WRONG-CODE" }), json!({ "token": "x".repeat(40) }), json!({ "token": "" }), json!({})] {
            assert_eq!(s.login(body.clone()).status(), Code::FORBIDDEN, "{body}");
        }
        assert_eq!(s.send("nonsense", "tree", json!({})).status(), Code::UNAUTHORIZED);
        // The server token opens the file routes, not these: a browser must sign in.
        assert_eq!(s.send(&s.token, "tree", json!({})).status(), Code::UNAUTHORIZED);
    }

    #[test]
    fn a_session_opens_nothing_but_the_web_commands_and_changes() {
        let s = Server::new();
        let k = s.session(json!({ "token": s.token }));
        let get = |p: &str| s.c.get(format!("{}{p}", s.url)).bearer_auth(&k).send().unwrap().status();
        for p in ["/files", "/file?name=Main.md", "/vaults", "/vaults/Team/files", "/vaults/Team/file?name=Plan.md", "/access", "/shares", "/web/sessions"] {
            assert_eq!(get(p), Code::UNAUTHORIZED, "{p}");
        }
        for p in ["/pair", "/share?name=Main.md", "/vaults/Team/share?name=Plan.md"] {
            assert_eq!(s.c.post(format!("{}{p}", s.url)).bearer_auth(&k).send().unwrap().status(), Code::UNAUTHORIZED, "{p}");
        }
        assert_eq!(s.c.post(format!("{}/access", s.url)).bearer_auth(&k).json(&json!({ "vaults": ["Team"] })).send().unwrap().status(), Code::UNAUTHORIZED);
        assert_eq!(s.c.put(format!("{}/file?name=x.md&base=", s.url)).bearer_auth(&k).body("x").send().unwrap().status(), Code::UNAUTHORIZED);
        assert_eq!(get("/changes"), Code::OK);
        assert_eq!(get("/vaults/Team/changes"), Code::OK);
        // The apps' own tokens still hear about changes, and strangers don't.
        assert_eq!(s.c.get(format!("{}/changes", s.url)).bearer_auth(&s.token).send().unwrap().status(), Code::OK);
        assert_eq!(s.c.get(format!("{}/changes", s.url)).bearer_auth("nonsense").send().unwrap().status(), Code::UNAUTHORIZED);
    }

    #[test]
    fn a_guest_sees_only_their_vaults() {
        let s = Server::new();
        let r: Value = s.login(json!({ "code": s.guest(&["Team"]), "browser": "Firefox on Windows" })).json().unwrap();
        assert_eq!((names(&r), &r["owner"], &r["name"]), (vec!["Team"], &json!(false), &json!("Anna")));
        let k = r["session"].as_str().unwrap();
        assert_eq!(s.ok(k, "read", json!({ "vault": "Team", "path": "Plan.md" }))["text"], "# Plan\nShip it #work");
        for v in ["", "Private"] {
            for cmd in ["tree", "read", "search", "write", "trash_empty"] {
                assert_eq!(s.send(k, cmd, json!({ "vault": v, "path": "x.md", "query": "e" })).status(), Code::FORBIDDEN, "{v} {cmd}");
            }
        }
        assert_eq!(s.c.get(format!("{}/vaults/Private/changes", s.url)).bearer_auth(k).send().unwrap().status(), Code::FORBIDDEN);
        assert_eq!(s.send(k, "tree", json!({ "vault": "../Private" })).status(), Code::BAD_REQUEST);
        // The owner sees them by name, and can end it.
        let b = s.browsers();
        assert_eq!((b.len(), b[0].name.as_deref(), b[0].browser.as_str(), b[0].kept), (1, Some("Anna"), "Firefox on Windows", false));
        assert_eq!(s.c.delete(format!("{}/web/sessions/{}", s.url, b[0].id)).bearer_auth(&s.token).send().unwrap().status(), Code::NO_CONTENT);
        assert_eq!(s.send(k, "vaults", json!({})).status(), Code::UNAUTHORIZED);
    }

    #[test]
    fn taking_away_access_ends_a_guests_session() {
        let s = Server::new();
        let theirs = access::token_for(&s.vault, access::Pass::Vaults { name: "Ben".into(), vaults: vec!["Team".into()] }).unwrap();
        let k = s.session(json!({ "token": theirs, "stay": true }));
        s.ok(&k, "tree", json!({ "vault": "Team" }));
        let guests: Vec<access::Guest> = s.c.get(format!("{}/access", s.url)).bearer_auth(&s.token).send().unwrap().json().unwrap();
        s.c.delete(format!("{}/access/{}", s.url, guests[0].id)).bearer_auth(&s.token).send().unwrap();
        assert_eq!(s.send(&k, "tree", json!({ "vault": "Team" })).status(), Code::UNAUTHORIZED);
    }

    #[test]
    fn only_a_kept_session_outlives_a_restart_and_none_a_new_token() {
        let s = Server::new();
        let kept = s.session(json!({ "token": s.token, "stay": true }));
        let not = s.session(json!({ "token": s.token }));
        let file = s.file(".emerald/web-sessions.json");
        assert!(!file.contains(&kept) && !file.contains(&s.token), "only hashes: {file}");
        assert!(!file.contains(&digest(not.as_bytes())), "a session that wasn't kept is never written down");

        let s = Server::on(s.dir, s.token);
        s.ok(&kept, "tree", json!({}));
        assert_eq!(s.send(&not, "tree", json!({})).status(), Code::UNAUTHORIZED);
        assert_eq!(s.browsers().len(), 1);

        let old = s.token.clone();
        let s = Server::on(s.dir, "n".repeat(40));
        assert_eq!(s.send(&kept, "tree", json!({})).status(), Code::UNAUTHORIZED);
        // Signing out removes it.
        let s = Server::on(s.dir, old);
        s.ok(&kept, "logout", json!({}));
        assert_eq!(s.send(&kept, "tree", json!({})).status(), Code::UNAUTHORIZED);
        assert!(s.browsers().is_empty());
    }

    #[test]
    fn sessions_end_by_themselves() {
        let s = |kept, created, seen| Session { id: String::new(), key: String::new(), owner: String::new(), guest: None, browser: String::new(), created, seen, kept };
        let now = 100 * DAY;
        assert!(s(false, now - 5 * HOUR, now - HOUR + 1).alive(now));
        assert!(!s(false, now - 5 * HOUR, now - HOUR).alive(now), "the tab was closed");
        assert!(!s(false, now - DAY, now).alive(now), "a day is the longest");
        assert!(s(true, now - 90 * DAY, now - 29 * DAY).alive(now));
        assert!(!s(true, now - 90 * DAY, now - 30 * DAY).alive(now));

        // An unused one is refused, and gone from the file with the next change.
        let v = Server::new();
        let k = v.session(json!({ "token": v.token, "stay": true }));
        let p = store(v.dir.path());
        let mut all: Value = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
        all[0]["seen"] = (super::now() - 31 * DAY).into();
        fs::write(&p, all.to_string()).unwrap();
        assert_eq!(v.send(&k, "tree", json!({})).status(), Code::UNAUTHORIZED);
        // A list that can't be read is a server problem, not being signed out.
        fs::write(&p, "{").unwrap();
        assert_eq!(v.send(&k, "tree", json!({})).status(), Code::INTERNAL_SERVER_ERROR);
        assert_eq!(v.login(json!({ "token": v.token, "stay": true })).status(), Code::INTERNAL_SERVER_ERROR);
        assert_eq!(fs::read_to_string(&p).unwrap(), "{");
    }

    #[test]
    fn notes_are_written_without_losing_another_devices_change() {
        let s = Server::new();
        let k = s.session(json!({ "token": s.token }));
        let write = |text: &str, base: &str| s.ok(&k, "write", json!({ "vault": "Team", "path": "Plan.md", "text": text, "base": base }));
        let first = s.ok(&k, "read", json!({ "vault": "Team", "path": "Plan.md" }))["hash"].as_str().unwrap().to_owned();
        let r = write("mine", &first);
        assert_eq!(r, json!({ "hash": digest(b"mine"), "conflict": null, "stale": false }));
        // The same text again is no conflict, whatever it was based on.
        assert_eq!(write("mine", &first)["conflict"], Value::Null);
        assert_eq!(s.file("Vaults/Team/Plan.md"), "mine");

        // Another device was faster: its text stays, ours is kept beside it.
        fs::write(s.dir.path().join("Vaults/Team/Plan.md"), "theirs").unwrap();
        let r = write("mine, longer", &digest(b"mine"));
        assert_eq!((&r["hash"], &r["stale"]), (&json!(digest(b"theirs")), &json!(true)));
        let copy = r["conflict"].as_str().unwrap();
        assert_eq!(notes::conflict_original(copy).as_deref(), Some("Plan.md"));
        assert_eq!((s.file("Vaults/Team/Plan.md"), s.file(&format!("Vaults/Team/{copy}"))), ("theirs".into(), "mine, longer".into()));
        // Emptying a note someone else just changed leaves nothing to keep.
        assert_eq!(write("", &digest(b"mine")), json!({ "hash": digest(b"theirs"), "conflict": null, "stale": true }));

        // Settling it: refused when the note changed since it was read, done otherwise.
        let settle = |base: &str| s.send(&k, "conflict_resolve", json!({ "vault": "Team", "path": copy, "text": "both", "base": base })).status();
        assert_eq!(settle(&first), Code::CONFLICT);
        assert_eq!(settle(&digest(b"theirs")), Code::OK);
        assert_eq!(s.file("Vaults/Team/Plan.md"), "both");
        assert_eq!(s.ok(&k, "tree", json!({ "vault": "Team" }))["files"].as_array().unwrap().len(), 1);

        // Deleted elsewhere while it was written: the text comes back.
        fs::remove_file(s.dir.path().join("Vaults/Team/Plan.md")).unwrap();
        assert_eq!(write("still here", &digest(b"both"))["stale"], false);
        assert_eq!(s.file("Vaults/Team/Plan.md"), "still here");
        // Text that isn't UTF-8 would be damaged by the next save, so it doesn't open.
        fs::write(s.dir.path().join("Vaults/Team/Old.md"), [0xe4, 0x62]).unwrap();
        assert_eq!(s.send(&k, "read", json!({ "vault": "Team", "path": "Old.md" })).status(), Code::BAD_REQUEST);
    }

    #[test]
    fn every_command_works_on_the_vault_it_names() {
        let s = Server::new();
        let k = s.session(json!({ "token": s.token }));
        let go = |cmd: &str, mut body: Value| {
            body["vault"] = "Team".into();
            s.ok(&k, cmd, body)
        };
        assert_eq!(go("create", json!({ "folder": "Ideas/" })), "Ideas/Untitled.md");
        go("rename", json!({ "from": "Ideas/Untitled.md", "to": "Ideas/App.md" }));
        go("write", json!({ "path": "Ideas/App.md", "text": "see [[Plan]]", "base": digest(b"") }));
        assert_eq!(go("backlinks", json!({ "path": "Plan.md" }))[0]["from"], "Ideas/App.md");
        assert_eq!(go("resolve", json!({ "from": "Ideas/App.md", "target": "Plan" })), "Plan.md");
        assert_eq!(go("outline", json!({ "path": "Plan.md" }))[0]["text"], "Plan");
        assert_eq!(go("search", json!({ "query": "ship" }))[0]["path"], "Plan.md");
        assert_eq!(go("index", json!({})).as_array().unwrap().len(), 2);
        assert_eq!(go("duplicate", json!({ "path": "Plan.md" })), "Plan copy.md");
        assert_eq!(go("daily", json!({ "date": "2026-12-02" })), "Daily/2026-12-02.md");
        go("create_folder", json!({ "path": "Empty" }));
        assert!(go("tree", json!({}))["dirs"].as_array().unwrap().contains(&json!("Empty/")));

        let file = go("trash", json!({ "path": "Ideas/" }));
        assert_eq!(go("exists", json!({ "path": "Ideas/App.md" })), false);
        assert_eq!(go("trash_list", json!({}))[0]["path"], "Ideas");
        // The trash is the server's own: other devices don't get it.
        let listed: Value = s.c.get(format!("{}/vaults/Team/files", s.url)).bearer_auth(&s.token).send().unwrap().json().unwrap();
        assert!(listed.as_object().unwrap().keys().all(|n| !n.contains("trash")), "{listed}");
        go("trash_restore", json!({ "file": file }));
        assert_eq!(go("exists", json!({ "path": "Ideas/App.md" })), true);
        let file = go("trash", json!({ "path": "Plan copy.md" }));
        go("trash_delete", json!({ "file": file }));
        go("trash_empty", json!({}));

        // The main vault next to it: its own notes, and no sign of the others.
        let main = s.ok(&k, "tree", json!({}));
        assert_eq!((main["files"].as_array().unwrap().len(), main["dirs"].as_array().unwrap().len()), (1, 0));
        assert!(s.ok(&k, "search", json!({ "query": "secret" })).as_array().unwrap().is_empty());
        for (cmd, body) in [
            ("read", json!({ "path": "Vaults/Private/Diary.md" })),
            ("read", json!({ "path": ".emerald/web-sessions.json" })),
            ("read", json!({ "path": "../x.md" })),
            ("write", json!({ "path": "page.html", "text": "x" })),
            ("rename", json!({ "from": "Main.md", "to": "Vaults/Private/Main.md" })),
            ("create", json!({ "folder": "Vaults/Private" })),
            ("daily", json!({ "date": "../../x" })),
        ] {
            assert_eq!(s.send(&k, cmd, body.clone()).status(), Code::BAD_REQUEST, "{cmd} {body}");
        }
        assert_eq!(s.send(&k, "format_disk", json!({})).status(), Code::NOT_FOUND);
    }

    #[test]
    fn other_devices_hear_about_a_note_written_in_the_browser() {
        let s = Server::new();
        let k = s.session(json!({ "token": s.token }));
        let token = |after: &str| s.c.get(format!("{}/vaults/Team/changes?after={after}", s.url)).bearer_auth(&s.token).send().unwrap().text().unwrap();
        let before = token("");
        s.ok(&k, "search", json!({ "vault": "Team", "query": "ship" }));
        s.ok(&k, "write", json!({ "path": "Main.md", "text": "x" }));
        assert_eq!(token(""), before, "reading, or another vault, is no change here");
        s.ok(&k, "write", json!({ "vault": "Team", "path": "New.md", "text": "x" }));
        assert_ne!(token(&before), before);
    }

    #[test]
    fn only_the_web_app_may_read_the_answers() {
        let s = Server::new();
        let mine = "https://notes.example.org";
        let other = Vault { web: std::sync::Arc::new(Web::with_origin("https://notes.example.org/").unwrap()), ..Vault::new(s.dir.path().to_owned(), s.token.clone()).unwrap() };
        let own = listen(other);
        let ask = |url: &str, path: &str, origin: &str| {
            let r = s.c.request(reqwest::Method::OPTIONS, format!("{url}{path}")).header("origin", origin).header("access-control-request-method", "POST").send().unwrap();
            r.headers().get("access-control-allow-origin").map(|o| o.to_str().unwrap().to_owned())
        };
        for p in ["/web", "/web/login", "/web/tree", "/changes", "/vaults/Team/changes"] {
            assert_eq!(ask(&s.url, p, WEB_APP).as_deref(), Some(WEB_APP), "{p}");
            assert_eq!(ask(&s.url, p, mine), None, "{p}");
            assert_eq!(ask(&own, p, mine).as_deref(), Some(mine), "{p}");
            for bad in ["https://app.getemerald.de.example.org", "http://app.getemerald.de", "null"] {
                assert_eq!(ask(&s.url, p, bad), None, "{p} {bad}");
            }
        }
        for p in ["/files", "/file", "/vaults", "/vaults/changes", "/vaults/Team/files", "/pair", "/pair/redeem", "/access", "/shares", "/web/sessions", "/web/sessions/x"] {
            assert_eq!(ask(&s.url, p, WEB_APP), None, "{p}");
        }
        // Errors carry the header too, and nothing may be stored on the way.
        for (path, code) in [("/web/tree", Code::UNAUTHORIZED), ("/web/login", Code::FORBIDDEN)] {
            let r = s.c.post(format!("{}{path}", s.url)).header("origin", WEB_APP).bearer_auth("x").json(&json!({})).send().unwrap();
            assert_eq!((r.status(), r.headers()["access-control-allow-origin"].to_str().unwrap(), r.headers()["cache-control"].to_str().unwrap()), (code, WEB_APP, "no-store"));
        }
        assert!(Web::with_origin("*").is_err() && Web::with_origin("notes.example.org").is_err() && Web::with_origin("https://a.org/app").is_err());
    }
}
