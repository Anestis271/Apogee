use apogee_platform::{
    HostPointerSample, HostPointerTracker, init_process_dpi_awareness,
    project_screen_point_to_client,
};

#[test]
fn host_pointer_sample_outside_has_canonical_zeroed_fields() {
    let out = HostPointerSample::outside();
    assert!(!out.inside);
    assert_eq!(out.client_x_phys, 0);
    assert_eq!(out.client_y_phys, 0);
    assert_eq!(out.client_w_phys, 0);
    assert_eq!(out.client_h_phys, 0);
    assert_eq!(out.window_title, None);
}

#[test]
fn project_screen_point_enforces_exact_half_open_client_boundaries() {
    let origin_x = 100;
    let origin_y = 200;
    let w = 1920;
    let h = 1080;

    // Exact top-left (0, 0) and bottom-right (w - 1, h - 1) MUST be inside.
    let top_left = project_screen_point_to_client(
        origin_x,
        origin_y,
        origin_x,
        origin_y,
        w,
        h,
        Some("Apogee".to_string()),
    );
    assert_eq!(
        top_left,
        HostPointerSample {
            inside: true,
            client_x_phys: 0,
            client_y_phys: 0,
            client_w_phys: 1920,
            client_h_phys: 1080,
            window_title: Some("Apogee".to_string()),
        }
    );

    let bottom_right = project_screen_point_to_client(
        origin_x + w - 1,
        origin_y + h - 1,
        origin_x,
        origin_y,
        w,
        h,
        Some("Apogee".to_string()),
    );
    assert_eq!(
        bottom_right,
        HostPointerSample {
            inside: true,
            client_x_phys: 1919,
            client_y_phys: 1079,
            client_w_phys: 1920,
            client_h_phys: 1080,
            window_title: Some("Apogee".to_string()),
        }
    );

    // Minimal 1x1 client rect: only (origin_x, origin_y) is inside.
    let unit = project_screen_point_to_client(50, 75, 50, 75, 1, 1, Some("Unit".to_string()));
    assert_eq!(
        unit,
        HostPointerSample {
            inside: true,
            client_x_phys: 0,
            client_y_phys: 0,
            client_w_phys: 1,
            client_h_phys: 1,
            window_title: Some("Unit".to_string()),
        }
    );
    for (cx, cy) in [(49, 75), (51, 75), (50, 74), (50, 76), (51, 76), (49, 74)] {
        assert_eq!(
            project_screen_point_to_client(cx, cy, 50, 75, 1, 1, Some("Unit".to_string())),
            HostPointerSample::outside(),
            "1x1 exterior point ({cx}, {cy}) must be outside"
        );
    }

    // All 8 adjacent exterior edges/corners around [origin, origin + size) MUST be strictly outside
    // and clear window_title to None.
    let exterior_points = [
        (origin_x - 1, origin_y),
        (origin_x, origin_y - 1),
        (origin_x - 1, origin_y - 1),
        (origin_x + w, origin_y),
        (origin_x + w, origin_y + h - 1),
        (origin_x, origin_y + h),
        (origin_x + w - 1, origin_y + h),
        (origin_x + w, origin_y + h),
    ];
    for (cx, cy) in exterior_points {
        let s = project_screen_point_to_client(
            cx,
            cy,
            origin_x,
            origin_y,
            w,
            h,
            Some("ShouldBeDropped".to_string()),
        );
        assert_eq!(
            s,
            HostPointerSample::outside(),
            "exterior point ({cx}, {cy}) must produce canonical outside()"
        );
    }
}

#[test]
fn project_screen_point_rejects_zero_and_negative_client_dimensions() {
    let invalid_dims = [
        (0, 0),
        (0, 1080),
        (1920, 0),
        (-1, 1080),
        (1920, -1),
        (-1920, -1080),
        (i32::MIN, i32::MIN),
        (i32::MIN, 1),
        (1, i32::MIN),
    ];

    for (w, h) in invalid_dims {
        for (cx, cy, ox, oy) in [
            (0, 0, 0, 0),
            (-100, -100, -100, -100),
            (i32::MIN, i32::MIN, i32::MIN, i32::MIN),
            (i32::MAX, i32::MAX, i32::MAX, i32::MAX),
        ] {
            let s = project_screen_point_to_client(
                cx,
                cy,
                ox,
                oy,
                w,
                h,
                Some("Apogee".to_string()),
            );
            assert_eq!(
                s,
                HostPointerSample::outside(),
                "non-positive dims ({w}x{h}) at cursor=({cx},{cy}) origin=({ox},{oy}) must be outside"
            );
        }
    }
}

#[test]
fn project_screen_point_handles_negative_multimonitor_and_origin_straddling_layouts() {
    // Secondary monitor positioned left & above primary monitor: [-2560, 0) x [-1440, 0).
    let origin_x = -2560;
    let origin_y = -1440;
    let w = 2560;
    let h = 1440;

    let left_top = project_screen_point_to_client(
        -2560,
        -1440,
        origin_x,
        origin_y,
        w,
        h,
        Some("Left Monitor".to_string()),
    );
    assert!(left_top.inside);
    assert_eq!((left_top.client_x_phys, left_top.client_y_phys), (0, 0));
    assert_eq!((left_top.client_w_phys, left_top.client_h_phys), (2560, 1440));

    let neg_interior = project_screen_point_to_client(
        -1,
        -1,
        origin_x,
        origin_y,
        w,
        h,
        Some("Left Monitor".to_string()),
    );
    assert!(neg_interior.inside);
    assert_eq!(
        (neg_interior.client_x_phys, neg_interior.client_y_phys),
        (2559, 1439)
    );

    // (0, 0) lies on primary monitor immediately outside left monitor's right/bottom edge.
    assert_eq!(
        project_screen_point_to_client(0, -100, origin_x, origin_y, w, h, None),
        HostPointerSample::outside()
    );
    assert_eq!(
        project_screen_point_to_client(-100, 0, origin_x, origin_y, w, h, None),
        HostPointerSample::outside()
    );
    assert_eq!(
        project_screen_point_to_client(-2561, -1440, origin_x, origin_y, w, h, None),
        HostPointerSample::outside()
    );

    // Window straddling monitor boundary from negative to positive screen coordinates.
    let straddle = project_screen_point_to_client(
        200,
        150,
        -500,
        -300,
        1200,
        800,
        Some("Straddle".to_string()),
    );
    assert_eq!(
        straddle,
        HostPointerSample {
            inside: true,
            client_x_phys: 700,
            client_y_phys: 450,
            client_w_phys: 1200,
            client_h_phys: 800,
            window_title: Some("Straddle".to_string()),
        }
    );
}

#[test]
fn project_screen_point_survives_i32_min_max_extremes_without_overflow() {
    // 1. Maximum positive span (i32::MAX - i32::MIN = 2^32 - 1 > i32::MAX): MUST NOT overflow, strictly outside.
    assert_eq!(
        project_screen_point_to_client(
            i32::MAX,
            i32::MAX,
            i32::MIN,
            i32::MIN,
            i32::MAX,
            i32::MAX,
            Some("MaxSpan".to_string()),
        ),
        HostPointerSample::outside()
    );

    // 2. Maximum negative span (i32::MIN - i32::MAX = -(2^32 - 1)): MUST NOT overflow, strictly outside.
    assert_eq!(
        project_screen_point_to_client(
            i32::MIN,
            i32::MIN,
            i32::MAX,
            i32::MAX,
            i32::MAX,
            i32::MAX,
            Some("NegSpan".to_string()),
        ),
        HostPointerSample::outside()
    );

    // 3. Exact upper interior bound when anchored at i32::MIN with width/height = i32::MAX:
    //    dx = (-2) - (-2147483648) = 2147483646 == i32::MAX - 1 (inside).
    let max_valid = project_screen_point_to_client(
        -2,
        -2,
        i32::MIN,
        i32::MIN,
        i32::MAX,
        i32::MAX,
        Some("EdgeInside".to_string()),
    );
    assert_eq!(
        max_valid,
        HostPointerSample {
            inside: true,
            client_x_phys: i32::MAX - 1,
            client_y_phys: i32::MAX - 1,
            client_w_phys: i32::MAX as u32,
            client_h_phys: i32::MAX as u32,
            window_title: Some("EdgeInside".to_string()),
        }
    );

    //    dx = (-1) - (-2147483648) = 2147483647 == i32::MAX == client_w (strictly outside).
    assert_eq!(
        project_screen_point_to_client(
            -1,
            -1,
            i32::MIN,
            i32::MIN,
            i32::MAX,
            i32::MAX,
            Some("EdgeOutside".to_string()),
        ),
        HostPointerSample::outside()
    );

    // 4. Origin near i32::MAX where `origin + client_w` would overflow i32, yet cursor is inside.
    let near_max = project_screen_point_to_client(
        i32::MAX,
        i32::MAX,
        i32::MAX - 10,
        i32::MAX - 25,
        100,
        100,
        Some("NearMax".to_string()),
    );
    assert_eq!(
        near_max,
        HostPointerSample {
            inside: true,
            client_x_phys: 10,
            client_y_phys: 25,
            client_w_phys: 100,
            client_h_phys: 100,
            window_title: Some("NearMax".to_string()),
        }
    );

    // 5. Origin at exact (i32::MAX, i32::MAX) with 1x1 client rect.
    let exact_max = project_screen_point_to_client(
        i32::MAX,
        i32::MAX,
        i32::MAX,
        i32::MAX,
        1,
        1,
        None,
    );
    assert!(exact_max.inside);
    assert_eq!((exact_max.client_x_phys, exact_max.client_y_phys), (0, 0));

    // 6. Origin at exact (i32::MIN, i32::MIN) with cursor at (i32::MIN, i32::MIN).
    let exact_min = project_screen_point_to_client(
        i32::MIN,
        i32::MIN,
        i32::MIN,
        i32::MIN,
        1,
        1,
        None,
    );
    assert!(exact_min.inside);
    assert_eq!((exact_min.client_x_phys, exact_min.client_y_phys), (0, 0));
}

#[test]
fn project_screen_point_sanitizes_whitespace_and_preserves_trimmed_titles() {
    let blank_titles = [
        None,
        Some(String::new()),
        Some(" ".to_string()),
        Some("   \t\r\n   ".to_string()),
        Some("\u{00A0}\u{2003}\u{3000}".to_string()),
    ];
    for raw in blank_titles {
        let s = project_screen_point_to_client(10, 20, 0, 0, 800, 600, raw.clone());
        assert!(s.inside);
        assert_eq!(
            s.window_title, None,
            "blank/whitespace-only title {raw:?} must sanitize to None"
        );
    }

    let trimmed = project_screen_point_to_client(
        10,
        20,
        0,
        0,
        800,
        600,
        Some("  \tApogee — 工作台 Workbench\r\n  ".to_string()),
    );
    assert!(trimmed.inside);
    assert_eq!(
        trimmed.window_title.as_deref(),
        Some("Apogee — 工作台 Workbench")
    );
}

#[test]
fn host_pointer_tracker_and_dpi_awareness_never_panic_and_respect_invariants() {
    // Idempotent DPI awareness opt-in (multiple calls must never panic).
    init_process_dpi_awareness();
    init_process_dpi_awareness();

    assert_eq!(HostPointerTracker::is_supported(), cfg!(target_os = "windows"));

    let mut tracker = HostPointerTracker::new();
    let mut default_tracker = HostPointerTracker::default();

    for step in 0..8 {
        let sample_a = tracker.poll();
        let sample_b = default_tracker.poll();

        if HostPointerTracker::is_supported() {
            for sample in [sample_a, sample_b] {
                let s = sample.expect("supported platform must return Some(HostPointerSample)");
                if s.inside {
                    assert!(s.client_w_phys > 0, "step {step}: inside sample must have width > 0");
                    assert!(s.client_h_phys > 0, "step {step}: inside sample must have height > 0");
                    assert!(
                        s.client_x_phys >= 0 && (s.client_x_phys as u32) < s.client_w_phys,
                        "step {step}: client_x_phys out of bounds: {s:?}"
                    );
                    assert!(
                        s.client_y_phys >= 0 && (s.client_y_phys as u32) < s.client_h_phys,
                        "step {step}: client_y_phys out of bounds: {s:?}"
                    );
                    if let Some(ref title) = s.window_title {
                        assert!(
                            !title.trim().is_empty() && title == title.trim(),
                            "step {step}: window_title must be non-empty and trimmed: {title:?}"
                        );
                    }
                } else {
                    assert_eq!(
                        s,
                        HostPointerSample::outside(),
                        "step {step}: outside sample must be canonical outside()"
                    );
                }
            }
        } else {
            assert_eq!(sample_a, None);
            assert_eq!(sample_b, None);
        }
    }
}
