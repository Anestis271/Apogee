use apogee_cdp::{
    CdpError, CdpSession, CdpTarget, TargetRole, build_bootstrap_script,
    build_bootstrap_script_for_role, classify_target_with_dev_origin, is_method_allowed,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

fn make_target(target_type: &str, url: &str) -> CdpTarget {
    CdpTarget {
        id: "target-adv-2".to_string(),
        target_type: target_type.to_string(),
        title: "Adversarial Workbench".to_string(),
        url: url.to_string(),
        web_socket_debugger_url: Some("ws://127.0.0.1:9222/devtools/page/target-adv-2".into()),
    }
}

#[test]
fn cdp_allowlist_rejects_homoglyphs_control_chars_and_expanded_target_methods() {
    let sneaky_disallowed = [
        // Exact forbidden domains & expansion methods
        "Target.setAutoAttach",
        "Target.exposeDevToolsProtocol",
        "Network.setCookie",
        "Debugger.evaluateOnCallFrame",
        "Fetch.authRequired",
        "Input.synthesizePinchGesture",
        // Control chars / whitespace / zero-width spoofing around valid names
        "Runtime.evaluate\u{200B}",
        "\u{FEFF}Runtime.evaluate",
        "Runtime.\u{0000}evaluate",
        "Browser.getVersion\t",
        "Target.getTargets\r\n",
        // Unicode Cyrillic homoglyph ('е' U+0435 instead of ASCII 'e')
        "Runtime.\u{0435}valuate",
        // Double dot / prefix / suffix tricks
        "Target..getTargets",
        "Target.getTargets.extra",
        "foo.Runtime.evaluate",
    ];

    for method in sneaky_disallowed {
        assert!(
            !is_method_allowed(method),
            "sneaky method '{method:?}' MUST NOT bypass the 8-method allowlist"
        );
    }
}

#[test]
fn classify_target_with_dev_origin_rejects_non_origin_paths_queries_fragments_and_backslashes() {
    let gateway = Some("http://127.0.0.1:45678");

    // Non-origin APOGEE_DEV_HOST_ORIGIN strings (containing path, query, fragment, backslash, or
    // whitespace/control characters) MUST be rejected fail-closed even when matching the target URL.
    let non_origin_dev_values = [
        "http://127.0.0.1:4567/workbench",
        "http://127.0.0.1:4567/a/b/c",
        "http://localhost:5173/index.html",
        "http://127.0.0.1:4567?mode=dev",
        "http://127.0.0.1:4567#hash",
        "http://127.0.0.1:4567\\evil.com",
        "http://127.0.0.1:\t4567",
        "http://127.0.0.1:4567\t/evil",
        "http://127.0.0.1:4567\x00",
        "http://[::1]:5173/subpath",
        "http://[::1]:5173?x=1",
        "http://[::1]:5173#frag",
        "http://127.0.0.1:4567 /evil",
    ];

    for bad_dev in non_origin_dev_values {
        for target_type in ["page", "webview", "iframe"] {
            let exact = make_target(target_type, bad_dev);
            assert_eq!(
                classify_target_with_dev_origin(&exact, gateway, Some(bad_dev)),
                None,
                "non-origin dev_host_origin '{bad_dev:?}' MUST be rejected for {target_type}"
            );
            let child = make_target(target_type, &format!("{bad_dev}/child"));
            assert_eq!(
                classify_target_with_dev_origin(&child, gateway, Some(bad_dev)),
                None,
                "non-origin dev_host_origin '{bad_dev:?}' MUST be rejected on child URL for {target_type}"
            );
        }
    }

    // Valid origin with trailing slash continues to match clean loopback URLs
    let valid_dev = Some("http://127.0.0.1:4567/");
    assert_eq!(
        classify_target_with_dev_origin(
            &make_target("page", "http://127.0.0.1:4567/workbench?v=1"),
            gateway,
            valid_dev
        ),
        Some(TargetRole::Primary)
    );
}

#[test]
fn bootstrap_script_enforces_csp_fetch_simple_get_fallback_and_unconditional_blob_revocation() {
    let token = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    let origin = "http://127.0.0.1:54321";

    for role in [TargetRole::Primary, TargetRole::SubPanel] {
        let script = build_bootstrap_script_for_role(origin, token, 1_700_000_000, role);
        assert!(
            script.len() < 1500,
            "bootstrap ({role:?}) exceeded 1.5 KB budget: {} bytes",
            script.len()
        );

        // 1. Epoch idempotency + prior teardown invocation
        assert!(script.contains("G.__apogeeBootEpoch === CFG.epoch"));
        assert!(script.contains("G.__apogeeTeardown()"));
        assert!(script.contains("encodeURIComponent(CFG.token)"));

        // 2. Native ESM import first, then authenticated fetch with X-Apogee-Token, then simple GET fallback,
        //    revoking Blob URL immediately after import(bUrl) and invoking bootApogee strictly after module load
        let import_idx = script.find("import(url)").expect("native import(url)");
        let auth_fetch_idx = script
            .find("fetch(url, { headers: { 'X-Apogee-Token': CFG.token } })")
            .expect("authenticated fetch fallback");
        let simple_get_idx = script
            .find(".catch(() => fetch(url))")
            .expect("simple-GET CORS fallback");
        let status_check_idx = script
            .find("if (!r.ok) throw new Error")
            .expect("non-OK HTTP status guard");
        let create_blob_idx = script
            .find("URL.createObjectURL(new Blob([code]")
            .expect("Blob URL creation");
        let revoke_finally_idx = script
            .find("import(bUrl).finally(() => URL.revokeObjectURL(bUrl))")
            .expect("unconditional immediate Blob URL revocation in import(bUrl).finally()");
        let boot_call_idx = script
            .find(".then((m) => m?.bootApogee?.(CFG))")
            .expect("single bootApogee invocation after module resolution");

        assert!(import_idx < auth_fetch_idx);
        assert!(auth_fetch_idx < simple_get_idx);
        assert!(simple_get_idx < status_check_idx);
        assert!(status_check_idx < create_blob_idx);
        assert!(create_blob_idx < revoke_finally_idx);
        assert!(revoke_finally_idx < boot_call_idx);
    }

    // Convenience helper defaults strictly to Primary role
    assert_eq!(
        build_bootstrap_script(origin, token, 7),
        build_bootstrap_script_for_role(origin, token, 7, TargetRole::Primary)
    );
}

#[test]
fn bootstrap_script_executes_all_csp_fallback_and_blob_revocation_paths_in_node_runtime() {
    let token = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    let origin = "http://127.0.0.1:54321";
    let script_v1 = build_bootstrap_script_for_role(origin, token, 101, TargetRole::Primary);
    let script_v2 = build_bootstrap_script_for_role(origin, token, 102, TargetRole::SubPanel);

    let harness = r#"
const vm = require('node:vm');
const assert = require('node:assert/strict');
const scriptV1 = process.env.APOGEE_BOOT_V1;
const scriptV2 = process.env.APOGEE_BOOT_V2;

function rewriteDynamicImport(src) {
  return src.replace(/\bimport\(/g, '__mockImport(');
}

async function flushMicrotasks(n = 30) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

async function runScenario(name, opts) {
  const fetchCalls = [];
  const importCalls = [];
  const createdBlobs = [];
  const revokedBlobs = [];
  const bootCalls = [];
  const consoleErrors = [];
  let teardownCount = 0;
  let blobSeq = 0;

  const sandbox = {
    console: {
      warn: () => {},
      error: (...a) => consoleErrors.push(a.map(String).join(' ')),
    },
    document: { readyState: 'complete', addEventListener: () => {} },
    Blob: class FakeBlob { constructor(parts, meta) { this.parts = parts; this.meta = meta; } },
    URL: {
      createObjectURL: (blob) => {
        const u = `blob:test/${++blobSeq}`;
        createdBlobs.push({ url: u, text: blob.parts.join('') });
        return u;
      },
      revokeObjectURL: (u) => { revokedBlobs.push(u); },
    },
    fetch: (url, init) => {
      fetchCalls.push({ url, hasHeaders: Boolean(init && init.headers), tokenHdr: init?.headers?.['X-Apogee-Token'] ?? null });
      return opts.onFetch(url, init, fetchCalls.length);
    },
    __mockImport: (url) => {
      importCalls.push(url);
      return opts.onImport(url, bootCalls);
    },
    encodeURIComponent,
    Error,
    Promise,
  };
  sandbox.globalThis = sandbox;
  if (opts.setup) opts.setup(sandbox, () => { teardownCount += 1; });

  vm.runInNewContext(rewriteDynamicImport(opts.script ?? scriptV1), sandbox);
  if (opts.secondScript) {
    await flushMicrotasks();
    vm.runInNewContext(rewriteDynamicImport(opts.secondScript), sandbox);
  }
  await flushMicrotasks();
  return { fetchCalls, importCalls, createdBlobs, revokedBlobs, bootCalls, consoleErrors, teardownCount, sandbox };
}

(async () => {
  // 1. Native import(url) succeeds -> 1 boot, 0 fetch, 0 blobs
  {
    const r = await runScenario('native_ok', {
      onImport: async (_url, bootCalls) => ({ bootApogee: (cfg) => bootCalls.push(cfg) }),
      onFetch: async () => { throw new Error('unexpected fetch'); },
    });
    assert.equal(r.bootCalls.length, 1);
    assert.equal(r.bootCalls[0].role, 'primary');
    assert.equal(r.fetchCalls.length, 0);
    assert.equal(r.createdBlobs.length, 0);
    assert.equal(r.revokedBlobs.length, 0);
  }

  // 2. Native import(url) succeeds, bootApogee throws -> MUST NOT trigger CSP fetch/blob double-boot!
  {
    const r = await runScenario('boot_throw_no_double_boot', {
      onImport: async (_url, bootCalls) => ({
        bootApogee: (cfg) => {
          bootCalls.push(cfg);
          throw new Error('boot crash');
        },
      }),
      onFetch: async () => { throw new Error('must not fetch after native import succeeded'); },
    });
    assert.equal(r.bootCalls.length, 1, 'bootApogee must execute strictly once');
    assert.equal(r.fetchCalls.length, 0, 'boot error must not fall back to CSP fetch');
    assert.equal(r.createdBlobs.length, 0);
    assert.equal(r.consoleErrors.length, 1);
  }

  // 3. CSP blocks import(url) -> auth fetch succeeds -> Blob created, imported, REVOKED BEFORE pending bootApogee settles!
  {
    let releaseBoot;
    const r = await runScenario('csp_auth_fetch_immediate_revoke', {
      onImport: async (url, bootCalls) => {
        if (!url.startsWith('blob:')) throw new TypeError('CSP script-src blocked');
        return {
          bootApogee: (cfg) => {
            bootCalls.push(cfg);
            return new Promise((res) => { releaseBoot = res; });
          },
        };
      },
      onFetch: async () => ({ ok: true, status: 200, text: async () => 'export function bootApogee(){}' }),
    });
    assert.equal(r.fetchCalls.length, 1);
    assert.equal(r.fetchCalls[0].hasHeaders, true);
    assert.equal(r.createdBlobs.length, 1);
    assert.deepEqual(r.revokedBlobs, [r.createdBlobs[0].url], 'Blob URL must be revoked immediately upon import(bUrl) settle, even while bootApogee is pending');
    assert.equal(r.bootCalls.length, 1);
    releaseBoot?.();
  }

  // 4. CORS preflight blocks headered fetch -> simple GET fallback succeeds -> Blob created & revoked
  {
    const r = await runScenario('simple_get_fallback', {
      onImport: async (url, bootCalls) => {
        if (!url.startsWith('blob:')) throw new TypeError('CSP blocked');
        return { bootApogee: (cfg) => bootCalls.push(cfg) };
      },
      onFetch: async (_url, init) => {
        if (init && init.headers) throw new TypeError('CORS preflight blocked');
        return { ok: true, status: 200, text: async () => 'export function bootApogee(){}' };
      },
    });
    assert.equal(r.fetchCalls.length, 2);
    assert.equal(r.fetchCalls[0].hasHeaders, true);
    assert.equal(r.fetchCalls[1].hasHeaders, false, 'second fetch must be headerless simple GET');
    assert.equal(r.createdBlobs.length, 1);
    assert.deepEqual(r.revokedBlobs, [r.createdBlobs[0].url]);
    assert.equal(r.bootCalls.length, 1);
  }

  // 5. Simple GET returns HTTP 403 -> 0 Blob URLs created, 0 boot calls
  {
    const r = await runScenario('http_403_no_blob', {
      onImport: async () => { throw new TypeError('CSP blocked'); },
      onFetch: async () => ({ ok: false, status: 403, text: async () => 'forbidden' }),
    });
    assert.equal(r.createdBlobs.length, 0);
    assert.equal(r.revokedBlobs.length, 0);
    assert.equal(r.bootCalls.length, 0);
    assert.equal(r.consoleErrors.length, 1);
  }

  // 6. import(bUrl) rejects -> Blob URL STILL revoked unconditionally!
  {
    const r = await runScenario('blob_import_reject_revokes', {
      onImport: async () => { throw new SyntaxError('broken module'); },
      onFetch: async () => ({ ok: true, status: 200, text: async () => 'export broken' }),
    });
    assert.equal(r.createdBlobs.length, 1);
    assert.deepEqual(r.revokedBlobs, [r.createdBlobs[0].url], 'failed blob import must still revoke Blob URL');
    assert.equal(r.bootCalls.length, 0);
    assert.equal(r.consoleErrors.length, 1);
  }

  // 7. Same epoch is idempotent no-op; newer epoch invokes prior __apogeeTeardown() before booting
  {
    const sameEpoch = await runScenario('same_epoch_noop', {
      script: scriptV1,
      secondScript: scriptV1,
      onImport: async (_url, bootCalls) => ({ bootApogee: (cfg) => bootCalls.push(cfg) }),
      onFetch: async () => { throw new Error('unexpected'); },
    });
    assert.equal(sameEpoch.bootCalls.length, 1);

    const newEpoch = await runScenario('new_epoch_teardown', {
      script: scriptV1,
      secondScript: scriptV2,
      setup: (sb, inc) => { sb.__apogeeTeardown = () => { inc(); }; },
      onImport: async (_url, bootCalls) => ({ bootApogee: (cfg) => bootCalls.push(cfg) }),
      onFetch: async () => { throw new Error('unexpected'); },
    });
    assert.equal(newEpoch.teardownCount, 2, 'teardown runs before initial attach and again on newer boot_epoch');
    assert.equal(newEpoch.bootCalls.length, 2);
    assert.equal(newEpoch.bootCalls[0].role, 'primary');
    assert.equal(newEpoch.bootCalls[1].role, 'sub-panel');
  }

  process.stdout.write('OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
"#;

    let output = Command::new("node")
        .arg("-e")
        .arg(harness)
        .env("APOGEE_BOOT_V1", &script_v1)
        .env("APOGEE_BOOT_V2", &script_v2)
        .output()
        .expect("execute node runtime harness for bootstrap script");

    assert!(
        output.status.success(),
        "bootstrap JS runtime harness failed:\nstdout: {}\nstderr: {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&output.stdout), "OK");
}

#[tokio::test]
async fn cdp_session_inject_bootstrap_subpanel_fallback_and_zero_residue_teardown() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().unwrap();
    let seen = Arc::new(tokio::sync::Mutex::new(Vec::<serde_json::Value>::new()));
    let seen_srv = Arc::clone(&seen);

    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.expect("accept");
        let ws = tokio_tungstenite::accept_async(stream).await.expect("ws");
        let (mut sink, mut rx) = ws.split();
        while let Some(Ok(Message::Text(txt))) = rx.next().await {
            let v: serde_json::Value = serde_json::from_str(&txt).unwrap();
            seen_srv.lock().await.push(v.clone());
            let id = v["id"].as_u64().unwrap();
            let method = v["method"].as_str().unwrap();
            let sid = v.get("sessionId").and_then(|s| s.as_str());

            let reply = match (method, sid) {
                // Simulate OOPIF sub-panel rejecting Page.addScriptToEvaluateOnNewDocument
                ("Page.addScriptToEvaluateOnNewDocument", Some("sub-sid-1")) => json!({
                    "id": id,
                    "error": { "code": -32000, "message": "not supported on OOPIF" }
                }),
                ("Page.addScriptToEvaluateOnNewDocument", Some("primary-fail")) => json!({
                    "id": id,
                    "error": { "code": -32000, "message": "primary registration failed" }
                }),
                ("Page.addScriptToEvaluateOnNewDocument", _) => json!({
                    "id": id,
                    "result": { "identifier": "script-id-42" }
                }),
                _ => json!({ "id": id, "result": {} }),
            };
            if sink.send(Message::Text(reply.to_string().into())).await.is_err() {
                break;
            }
        }
    });

    let session = CdpSession::connect(&format!("ws://{addr}")).await.unwrap();

    // 1. SubPanel gracefully falls back to Runtime.evaluate when addScriptToEvaluateOnNewDocument fails
    let sub_id = session
        .inject_bootstrap_in_session(
            Some("sub-sid-1"),
            "http://127.0.0.1:54321",
            "tok123",
            10,
            TargetRole::SubPanel,
        )
        .await
        .expect("sub-panel should succeed via Runtime.evaluate fallback");
    assert_eq!(sub_id, None);

    // 2. Primary propagates remote error from addScriptToEvaluateOnNewDocument (fail-closed)
    let primary_err = session
        .inject_bootstrap_in_session(
            Some("primary-fail"),
            "http://127.0.0.1:54321",
            "tok123",
            10,
            TargetRole::Primary,
        )
        .await
        .expect_err("primary must propagate registration error");
    assert!(matches!(primary_err, CdpError::Remote(_)));

    // 3. Normal Primary inject returns script identifier, then teardown removes script + evaluates teardown + detaches
    let prim_id = session
        .inject_bootstrap_in_session(
            Some("prim-sid-1"),
            "http://127.0.0.1:54321",
            "tok123",
            11,
            TargetRole::Primary,
        )
        .await
        .expect("primary inject");
    assert_eq!(prim_id.as_deref(), Some("script-id-42"));

    session
        .teardown_in_session(Some("prim-sid-1"), prim_id.as_deref())
        .await
        .expect("teardown");

    drop(session);
    let _ = tokio::time::timeout(Duration::from_secs(2), server).await;

    let frames = seen.lock().await;
    // Every single method sent on the wire MUST be in the strict 8-method allowlist
    for f in frames.iter() {
        let m = f["method"].as_str().unwrap();
        assert!(is_method_allowed(m), "wire frame used disallowed method '{m}'");
    }

    // Verify exact teardown sequence at tail of wire transcript
    let tail: Vec<&str> = frames
        .iter()
        .rev()
        .take(3)
        .map(|v| v["method"].as_str().unwrap())
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    assert_eq!(
        tail,
        vec![
            "Page.removeScriptToEvaluateOnNewDocument",
            "Runtime.evaluate",
            "Target.detachFromTarget",
        ]
    );
}
