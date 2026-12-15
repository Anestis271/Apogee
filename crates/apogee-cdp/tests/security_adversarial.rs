use apogee_cdp::{
    ActivePortEndpoint, CdpError, CdpSession, CdpTarget, HostFsmState, TargetRole,
    build_bootstrap_script, build_bootstrap_script_for_role, classify_target, is_eligible_target,
    is_method_allowed, read_active_port_endpoint,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

fn make_target(target_type: &str, url: &str, with_ws: bool) -> CdpTarget {
    CdpTarget {
        id: "target-adv-1".to_string(),
        target_type: target_type.to_string(),
        title: "Adversarial Target".to_string(),
        url: url.to_string(),
        web_socket_debugger_url: with_ws
            .then(|| "ws://127.0.0.1:9222/devtools/page/target-adv-1".to_string()),
    }
}

fn unique_temp_dir(label: &str) -> PathBuf {
    static COUNTER: AtomicUsize = AtomicUsize::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "apogee-cdp-adv-{label}-{}-{n}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

#[test]
fn allowlist_accepts_exact_eight_methods_and_rejects_unlisted_variants() {
    let allowed = [
        "Target.getTargets",
        "Target.setDiscoverTargets",
        "Target.attachToTarget",
        "Target.detachFromTarget",
        "Page.addScriptToEvaluateOnNewDocument",
        "Page.removeScriptToEvaluateOnNewDocument",
        "Runtime.evaluate",
        "Browser.getVersion",
    ];
    for method in allowed {
        assert!(
            is_method_allowed(method),
            "spec-required method '{method}' MUST be allowed"
        );
    }

    let disallowed = [
        // Forbidden sensitive domains
        "Network.enable",
        "Network.getCookies",
        "Network.setExtraHTTPHeaders",
        "Network.getResponseBody",
        "Debugger.enable",
        "Debugger.pause",
        "Debugger.setBreakpointByUrl",
        "Fetch.enable",
        "Fetch.continueRequest",
        "Fetch.fulfillRequest",
        "Input.dispatchKeyEvent",
        "Input.dispatchMouseEvent",
        "Input.insertText",
        // Unlisted methods in allowed domains
        "Page.navigate",
        "Page.enable",
        "Page.reload",
        "Page.captureScreenshot",
        "Page.setDocumentContent",
        "Target.createTarget",
        "Target.closeTarget",
        "Target.setAutoAttach",
        "Target.activateTarget",
        "Runtime.callFunctionOn",
        "Runtime.compileScript",
        "Runtime.enable",
        "Browser.close",
        "Browser.getWindowForTarget",
        // Other sensitive domains
        "Storage.getCookies",
        "DOM.getDocument",
        "Security.setIgnoreCertificateErrors",
        "Emulation.setDeviceMetricsOverride",
        // Case mutations
        "runtime.evaluate",
        "RUNTIME.EVALUATE",
        "Target.GetTargets",
        "target.getTargets",
        "Target.attachtotarget",
        "Page.addscripttoevaluateonnewdocument",
        "browser.getVersion",
        "Browser.getversion",
        // Whitespace, NUL, empty, malformed
        "",
        " ",
        ".",
        " Runtime.evaluate",
        "Runtime.evaluate ",
        "Runtime.evaluate\n",
        "Runtime.evaluate\r",
        "Runtime.evaluate\0",
        "Target.*",
    ];

    for method in disallowed {
        assert!(
            !is_method_allowed(method),
            "disallowed method '{method:?}' MUST be rejected"
        );
    }
}

#[tokio::test]
async fn cdp_session_rejects_disallowed_methods_without_sending_wire_frames() {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock CDP WS server");
    let addr = listener.local_addr().expect("local addr");
    let received_methods = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));
    let received_clone = Arc::clone(&received_methods);

    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.expect("accept tcp");
        let ws = tokio_tungstenite::accept_async(stream)
            .await
            .expect("accept ws");
        let (mut sink, mut rx) = ws.split();
        while let Some(Ok(Message::Text(text))) = rx.next().await {
            let v: serde_json::Value = serde_json::from_str(&text).expect("valid json");
            let id = v.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
            let method = v
                .get("method")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            received_clone.lock().await.push(method);
            let reply = json!({ "id": id, "result": { "product": "MockChromium/1.0" } });
            let _ = sink.send(Message::Text(reply.to_string().into())).await;
        }
    });

    let session = CdpSession::connect(&format!("ws://{addr}"))
        .await
        .expect("connect CdpSession");

    for bad in [
        "Network.enable",
        "Debugger.enable",
        "Fetch.enable",
        "Input.dispatchKeyEvent",
        "Page.navigate",
        "Target.createTarget",
        "runtime.evaluate",
        "",
    ] {
        let err = session
            .send(bad, json!({}))
            .await
            .expect_err("disallowed method must fail");
        assert!(
            matches!(err, CdpError::DisallowedMethod(ref m) if m == bad),
            "expected DisallowedMethod({bad:?}), got {err:?}"
        );
    }

    // Allowed method still succeeds and is the ONLY frame received by the mock server.
    let res = session
        .send("Browser.getVersion", json!({}))
        .await
        .expect("Browser.getVersion must succeed");
    assert_eq!(res["product"], "MockChromium/1.0");

    drop(session);
    let _ = tokio::time::timeout(Duration::from_secs(2), server).await;

    let methods = received_methods.lock().await;
    assert_eq!(
        methods.as_slice(),
        &["Browser.getVersion"],
        "disallowed methods must NEVER reach the wire"
    );
}

#[test]
fn classify_target_accepts_legitimate_primary_workbench_urls() {
    let valid_primary_urls = [
        "vscode-file://vscode-app/out/vs/code/electron-sandbox/workbench/workbench.html",
        "VSCODE-FILE://vscode-app/out/workbench.html",
        "app://antigravity/index.html",
        "APP://antigravity/index.html",
        "file:///C:/Users/demo/workbench.html",
        "file:///opt/antigravity/workbench.html",
        "http://127.0.0.1",
        "http://127.0.0.1/",
        "http://127.0.0.1:5173/workbench",
        "https://127.0.0.1:8443/app?mode=dev#main",
        "http://localhost",
        "http://localhost/",
        "http://localhost:3000/app",
        "https://LOCALHOST:9443/workbench",
        "http://[::1]",
        "http://[::1]/",
        "http://[::1]:5173/index.html",
        "https://[::1]:8443/app?x=1",
        "  vscode-file://vscode-app/trimmed.html  ",
    ];

    for url in valid_primary_urls {
        let target = make_target("page", url, true);
        assert_eq!(
            classify_target(&target, Some("http://127.0.0.1:45678")),
            Some(TargetRole::Primary),
            "expected Primary for page url '{url}'"
        );
    }
}

#[test]
fn classify_target_accepts_legitimate_subpanel_targets() {
    let subpanel_urls = [
        "vscode-webview://swarm-ui-001/index.html",
        "VSCODE-WEBVIEW://swarm-ui-001/index.html",
        "webview://artifact-viewer/index.html",
        "plugin://mcp-panel/view.html",
        "plugin:mcp-local/view",
        "vscode-file://vscode-app/out/subpanel.html",
        "app://antigravity/swarm.html",
        "file:///tmp/panel.html",
        "http://127.0.0.1:5173/panel",
        "https://localhost:8443/panel",
        "http://[::1]:3000/panel",
    ];

    for target_type in ["webview", "iframe"] {
        for url in subpanel_urls {
            let target = make_target(target_type, url, false);
            assert_eq!(
                classify_target(&target, Some("http://127.0.0.1:45678")),
                Some(TargetRole::SubPanel),
                "expected SubPanel for {target_type} url '{url}'"
            );
        }
    }

    for url in [
        "vscode-webview://swarm-ui/index.html",
        "webview://panel/index.html",
        "plugin://mcp/index.html",
        "plugin:local/view",
    ] {
        let target = make_target("page", url, true);
        assert_eq!(
            classify_target(&target, Some("http://127.0.0.1:45678")),
            Some(TargetRole::SubPanel),
            "expected SubPanel for page with subpanel scheme '{url}'"
        );
    }
}

#[test]
fn classify_target_rejects_external_origins_spoofing_and_blocked_schemes() {
    let rejected_urls = [
        // External internet & non-loopback IPs
        "https://example.com",
        "http://evil.com/workbench",
        "https://github.com/openai/repo",
        "http://192.168.1.1:8080/app",
        "http://10.0.0.1:3000/",
        "http://0.0.0.0:8080/",
        "http://127.0.0.2:8080/",
        "http://[::2]:8080/",
        "http://[::]:8080/",
        // Subdomain & suffix spoofing
        "http://localhost.evil.com",
        "https://localhost.evil.com:3000/index.html",
        "https://127.0.0.1.attacker.io",
        "http://127.0.0.1.attacker.io:5173/index.html",
        "http://sub.localhost:3000/",
        "http://evil-localhost:3000/",
        // Userinfo spoofing
        "http://localhost@evil.com",
        "https://localhost@evil.com/index.html",
        "http://127.0.0.1@evil.com/",
        "http://127.0.0.1:80@evil.com/path",
        "http://user:pass@127.0.0.1:5173/",
        "http://[::1]@evil.com/",
        // Invalid ports & malformed IPv6 authorities
        "http://127.0.0.1:0",
        "http://127.0.0.1:0/index.html",
        "http://localhost:0",
        "http://[::1]:0",
        "http://127.0.0.1:70000",
        "http://127.0.0.1:65536",
        "http://localhost:99999",
        "http://[::1]:70000",
        "http://127.0.0.1:-1",
        "http://127.0.0.1:",
        "http://127.0.0.1:80:80",
        "http://127.0.0.1:abc",
        "http://[::1",
        "http://::1:8080",
        "http://[::1]evil:8080",
        "http://:8080/",
        "http://",
        "https://",
        // Blocked / dangerous schemes
        "devtools://devtools/bundled/inspector.html",
        "DEVTOOLS://devtools/bundled/inspector.html",
        "chrome://settings",
        "chrome://inspect/#devices",
        "chrome-extension://abcdefghijklmnop/popup.html",
        "about:blank",
        "about:srcdoc",
        "data:text/html,<script>alert(1)</script>",
        "blob:http://127.0.0.1:5173/550e8400-e29b-41d4-a716-446655440000",
        "blob:https://evil.com/550e8400-e29b-41d4-a716-446655440000",
        "javascript:alert(1)",
        "ws://127.0.0.1:9222/devtools/page/1",
        "ftp://127.0.0.1/index.html",
        "",
        "   ",
    ];

    for target_type in ["page", "webview", "iframe"] {
        for url in rejected_urls {
            let target = make_target(target_type, url, true);
            assert_eq!(
                classify_target(&target, Some("http://127.0.0.1:45678")),
                None,
                "MUST reject {target_type} with url '{url}'"
            );
        }
    }
}

#[test]
fn classify_target_rejects_plus_signed_ports() {
    // RFC 3986 section 3.2.3: port = *DIGIT; leading '+' is NOT a valid port syntax.
    for url in [
        "http://127.0.0.1:+8080/app",
        "http://localhost:+3000/app",
        "http://[::1]:+5173/app",
    ] {
        let target = make_target("page", url, true);
        assert_eq!(
            classify_target(&target, None),
            None,
            "RFC 3986 forbids '+' sign in port for '{url}'"
        );
    }
}

#[test]
fn classify_target_rejects_non_attachable_target_types() {
    let invalid_types = [
        "service_worker",
        "worker",
        "shared_worker",
        "background_page",
        "browser",
        "other",
        "",
        "PAGE",
        "Iframe",
        "WebView",
    ];
    let local_urls = [
        "vscode-file://vscode-app/worker.js",
        "vscode-webview://swarm/sw.js",
        "http://127.0.0.1:5173/sw.js",
    ];

    for target_type in invalid_types {
        for url in local_urls {
            let target = make_target(target_type, url, true);
            assert_eq!(
                classify_target(&target, None),
                None,
                "target type '{target_type}' must be rejected even for local url '{url}'"
            );
        }
    }
}

#[test]
fn classify_target_blocks_gateway_self_injection_without_port_prefix_false_positive() {
    let gateway = Some("http://127.0.0.1:4567");
    let gateway_trailing = Some("http://127.0.0.1:4567/");

    for self_url in [
        "http://127.0.0.1:4567",
        "http://127.0.0.1:4567/",
        "http://127.0.0.1:4567/assets/kernel.js",
        "http://127.0.0.1:4567?token=secret",
        "http://127.0.0.1:4567#section",
        "HTTP://127.0.0.1:4567/ASSETS/KERNEL.JS",
    ] {
        for target_type in ["page", "iframe", "webview"] {
            let t = make_target(target_type, self_url, true);
            assert_eq!(
                classify_target(&t, gateway),
                None,
                "must block self-injection on {target_type} '{self_url}'"
            );
            assert_eq!(
                classify_target(&t, gateway_trailing),
                None,
                "must block self-injection (trailing slash gateway) on {target_type} '{self_url}'"
            );
        }
    }

    // Distinct port sharing prefix `4567` MUST NOT be falsely excluded!
    let other_port_page = make_target("page", "http://127.0.0.1:45678/workbench", true);
    assert_eq!(
        classify_target(&other_port_page, gateway),
        Some(TargetRole::Primary)
    );

    let other_port_iframe = make_target("iframe", "http://127.0.0.1:45678/panel", false);
    assert_eq!(
        classify_target(&other_port_iframe, gateway),
        Some(TargetRole::SubPanel)
    );

    // Different scheme on same port is a different origin.
    let https_same_port = make_target("page", "https://127.0.0.1:4567/workbench", true);
    assert_eq!(
        classify_target(&https_same_port, gateway),
        Some(TargetRole::Primary)
    );
}

#[test]
fn is_eligible_target_requires_ws_debugger_url_and_valid_classification() {
    assert!(is_eligible_target(&make_target(
        "page",
        "vscode-file://vscode-app/index.html",
        true
    )));
    assert!(!is_eligible_target(&make_target(
        "page",
        "vscode-file://vscode-app/index.html",
        false
    )));
    assert!(is_eligible_target(&make_target(
        "webview",
        "vscode-webview://swarm-1/index.html",
        true
    )));
    assert!(!is_eligible_target(&make_target(
        "webview",
        "vscode-webview://swarm-1/index.html",
        false
    )));
    assert!(!is_eligible_target(&make_target(
        "page",
        "https://evil.com",
        true
    )));
    assert!(!is_eligible_target(&make_target(
        "service_worker",
        "http://127.0.0.1:5173/sw.js",
        true
    )));
}

#[test]
fn bootstrap_script_size_budget_and_adversarial_json_escaping() {
    let realistic_token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    for role in [TargetRole::Primary, TargetRole::SubPanel] {
        let script = build_bootstrap_script_for_role(
            "http://127.0.0.1:65535",
            realistic_token,
            u64::MAX,
            role,
        );
        assert!(
            script.len() < 1500,
            "bootstrap payload for {role:?} exceeded 1500 bytes: {} bytes",
            script.len()
        );
        assert!(script.contains(&format!("\"{}\"", role.as_str())));
    }

    assert_eq!(
        build_bootstrap_script("http://127.0.0.1:41234", realistic_token, 42),
        build_bootstrap_script_for_role(
            "http://127.0.0.1:41234",
            realistic_token,
            42,
            TargetRole::Primary
        )
    );

    // Adversarial strings attempting JS string / object / template / newline breakout.
    let adv_origin = "http://127.0.0.1:41234\"}; alert('pwned'); //\n\r\\`${evil}`</script>";
    let adv_token = "tok\"en\\with\nnewlines\rand'quotes`and${1+1}};window.pwn=1;//";

    for role in [TargetRole::Primary, TargetRole::SubPanel] {
        let script = build_bootstrap_script_for_role(adv_origin, adv_token, 99, role);

        // Locate the single CFG line and verify no raw CR/LF broke out of the statement.
        let cfg_lines: Vec<&str> = script
            .lines()
            .filter(|l| l.trim_start().starts_with("const CFG = "))
            .collect();
        assert_eq!(cfg_lines.len(), 1, "expected exactly one CFG line");
        let cfg_line = cfg_lines[0].trim();
        assert!(
            cfg_line.ends_with("};"),
            "CFG declaration must close cleanly on the same line: {cfg_line}"
        );

        // Convert JS object keys on the CFG line to strict JSON and parse back!
        let obj_str = cfg_line
            .strip_prefix("const CFG = ")
            .and_then(|s| s.strip_suffix(';'))
            .expect("strip CFG wrapper");
        let json_str = obj_str
            .replacen("{ origin: ", "{\"origin\": ", 1)
            .replacen(", token: ", ", \"token\": ", 1)
            .replacen(", epoch: ", ", \"epoch\": ", 1)
            .replacen(", role: ", ", \"role\": ", 1);

        let parsed: serde_json::Value = serde_json::from_str(&json_str).unwrap_or_else(|e| {
            panic!("CFG object was corrupted by adversarial escaping ({e}): {json_str}")
        });
        assert_eq!(parsed["origin"].as_str(), Some(adv_origin));
        assert_eq!(parsed["token"].as_str(), Some(adv_token));
        assert_eq!(parsed["epoch"].as_u64(), Some(99));
        assert_eq!(parsed["role"].as_str(), Some(role.as_str()));
    }
}

#[test]
fn read_active_port_endpoint_handles_valid_malformed_and_missing_inputs() {
    let dir = unique_temp_dir("active-port");

    // 1. Missing file
    assert_eq!(
        read_active_port_endpoint(&dir.join("does-not-exist")),
        None
    );

    // 2. Directory path instead of file
    assert_eq!(read_active_port_endpoint(&dir), None);

    // 3. Port 0 -> None
    let p_zero = dir.join("port-zero");
    std::fs::write(&p_zero, "0\n/devtools/browser/abc\n").unwrap();
    assert_eq!(read_active_port_endpoint(&p_zero), None);

    // 4. Non-numeric / out-of-range / empty files -> None
    for (name, content) in [
        ("empty", ""),
        ("whitespace", "   \r\n\t\n  "),
        ("alpha", "abc\n/devtools/browser/abc\n"),
        ("negative", "-9222\n/devtools/browser/abc\n"),
        ("overflow", "65536\n/devtools/browser/abc\n"),
        ("huge", "999999\n/devtools/browser/abc\n"),
        ("trailing-junk", "9222abc\n/devtools/browser/abc\n"),
    ] {
        let p = dir.join(name);
        std::fs::write(&p, content).unwrap();
        assert_eq!(
            read_active_port_endpoint(&p),
            None,
            "malformed port file '{name}' ({content:?}) MUST return None"
        );
    }

    // 5. Leading/trailing whitespace & blank lines
    let p_ws = dir.join("padded");
    std::fs::write(
        &p_ws,
        "\r\n   \n   52024   \r\n\n   /devtools/browser/abc-123   \r\n",
    )
    .unwrap();
    let ep_ws = read_active_port_endpoint(&p_ws).expect("parse padded file");
    assert_eq!(
        ep_ws,
        ActivePortEndpoint {
            port: 52024,
            browser_ws_path: Some("/devtools/browser/abc-123".to_string()),
        }
    );
    assert_eq!(
        ep_ws.browser_ws_url().as_deref(),
        Some("ws://127.0.0.1:52024/devtools/browser/abc-123")
    );

    // 6. Port-only file (no line 2)
    let p_only = dir.join("port-only");
    std::fs::write(&p_only, "9222\n   \r\n").unwrap();
    let ep_only = read_active_port_endpoint(&p_only).expect("parse port-only file");
    assert_eq!(
        ep_only,
        ActivePortEndpoint {
            port: 9222,
            browser_ws_path: None,
        }
    );
    assert_eq!(ep_only.browser_ws_url(), None);

    // 7. Browser WS path without leading slash vs with leading slash
    let p_no_slash = dir.join("no-slash");
    std::fs::write(&p_no_slash, "9222\ndevtools/browser/no-leading-slash\n").unwrap();
    let ep_no_slash = read_active_port_endpoint(&p_no_slash).expect("parse no-slash file");
    assert_eq!(
        ep_no_slash.browser_ws_url().as_deref(),
        Some("ws://127.0.0.1:9222/devtools/browser/no-leading-slash")
    );

    let p_with_slash = dir.join("with-slash");
    std::fs::write(&p_with_slash, "9222\n/devtools/browser/with-leading-slash\n").unwrap();
    let ep_with_slash = read_active_port_endpoint(&p_with_slash).expect("parse with-slash file");
    assert_eq!(
        ep_with_slash.browser_ws_url().as_deref(),
        Some("ws://127.0.0.1:9222/devtools/browser/with-leading-slash")
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn read_active_port_endpoint_rejects_plus_signed_port() {
    let dir = unique_temp_dir("plus-port");
    let p = dir.join("DevToolsActivePort");
    std::fs::write(&p, "+9222\n/devtools/browser/abc\n").unwrap();
    let result = read_active_port_endpoint(&p);
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(
        result, None,
        "port string '+9222' is not strictly numeric and must be rejected"
    );
}

#[test]
fn host_fsm_state_transitions_and_saturating_backoff() {
    assert_eq!(HostFsmState::Idle.next_delay(), Duration::from_secs(1));
    assert_eq!(
        HostFsmState::Discovering.next_delay(),
        Duration::from_secs(1)
    );
    assert_eq!(HostFsmState::Attached.next_delay(), Duration::from_secs(3));

    assert_eq!(HostFsmState::Idle.on_discovered(), HostFsmState::Attached);
    assert_eq!(
        HostFsmState::Backoff { attempts: 99 }.on_discovered(),
        HostFsmState::Attached
    );

    // Failures from non-backoff states always start at attempts = 1 (2s)
    for start in [
        HostFsmState::Idle,
        HostFsmState::Discovering,
        HostFsmState::Attached,
    ] {
        let b1 = start.on_failure();
        assert_eq!(b1, HostFsmState::Backoff { attempts: 1 });
        assert_eq!(b1.next_delay(), Duration::from_secs(2));
    }

    // Exponential schedule: 2, 4, 8, 16, 30, 30...
    let mut state = HostFsmState::Idle;
    let expected_secs = [2u64, 4, 8, 16, 30, 30, 30];
    for expected in expected_secs {
        state = state.on_failure();
        assert_eq!(state.next_delay(), Duration::from_secs(expected));
    }

    // Saturating behavior at u32::MAX (must not panic or wrap)
    let saturated = HostFsmState::Backoff { attempts: u32::MAX }.on_failure();
    assert_eq!(saturated, HostFsmState::Backoff { attempts: u32::MAX });
    assert_eq!(saturated.next_delay(), Duration::from_secs(30));
}
