use music_core::{BuiltinSynth, Handle, PresetInfo, SoundSourceProvider};
use serde_json::{json, Value};

const RATE: u32 = 48_000;

fn synth_manifest() -> Value {
    serde_json::from_str(include_str!("fixtures/sound-source/synth.json"))
        .expect("synth fixture is valid JSON")
}

fn sf2_manifest() -> Value {
    serde_json::from_str(include_str!("fixtures/sound-source/sf2.json"))
        .expect("sf2 fixture is valid JSON")
}

fn loaded() -> (BuiltinSynth, Handle) {
    let mut provider = BuiltinSynth::default();
    let handle = provider
        .load(&synth_manifest())
        .expect("synth fixture loads");
    (provider, handle)
}

fn max_abs(block: &[f32]) -> f32 {
    block
        .iter()
        .fold(0.0f32, |max, sample| max.max(sample.abs()))
}

fn energy(block: &[f32]) -> f32 {
    block.iter().map(|sample| sample * sample).sum()
}

fn channel_energy(block: &[f32], channels: usize, channel: usize) -> f32 {
    block
        .iter()
        .skip(channel)
        .step_by(channels)
        .map(|sample| sample * sample)
        .sum()
}

#[test]
fn list_presets_reports_the_manifest() {
    let (provider, handle) = loaded();
    let presets = provider.list_presets(handle);
    assert_eq!(
        presets,
        vec![
            PresetInfo {
                id: "square_lead".into(),
                name: "Square Lead".into(),
                program: None,
                bank: None,
            },
            PresetInfo {
                id: "triangle_bass".into(),
                name: "Triangle Bass".into(),
                program: None,
                bank: None,
            },
            PresetInfo {
                id: "noise_perc".into(),
                name: "Noise Percussion".into(),
                program: None,
                bank: None,
            },
        ]
    );
}

#[test]
fn unknown_handle_never_panics() {
    let mut provider = BuiltinSynth::default();
    let handle = Handle::default();
    assert_eq!(
        provider.render_block(handle, 64, RATE).unwrap_err().code,
        "E_LOAD_FAILED"
    );
    provider.note_on(handle, "square_lead", 60, 100, 0);
    provider.note_off(handle, "square_lead", 60, 0);
    provider.set_param(handle, 0, "gain_db", -6.0);
    assert!(provider.list_presets(handle).is_empty());

    // A handle is dead once unloaded.
    let (mut provider, handle) = loaded();
    provider.unload(handle);
    assert_eq!(
        provider.render_block(handle, 64, RATE).unwrap_err().code,
        "E_LOAD_FAILED"
    );
    provider.note_on(handle, "square_lead", 60, 100, 0);
    provider.unload(handle);
}

#[test]
fn silent_until_a_note_arrives() {
    let (mut provider, handle) = loaded();
    let block = provider.render_block(handle, 256, RATE).unwrap();
    assert_eq!(block.len(), 256 * 2, "synth fixture is stereo");
    assert!(block.iter().all(|sample| *sample == 0.0));
}

#[test]
fn note_off_releases_to_silence() {
    let (mut provider, handle) = loaded();
    provider.note_on(handle, "square_lead", 69, 100, 0);
    let held = provider.render_block(handle, 4800, RATE).unwrap();
    assert!(max_abs(&held) > 0.0);

    provider.note_off(handle, "square_lead", 69, 0);
    // 100 ms covers the 80 ms release; the last 10 ms must be silent.
    let tail = provider.render_block(handle, 4800, RATE).unwrap();
    let settled = &tail[tail.len() - 960..];
    assert!(
        max_abs(settled) < 1e-6,
        "release tail must settle, max |sample| = {}",
        max_abs(settled)
    );

    let after = provider.render_block(handle, 512, RATE).unwrap();
    assert!(after.iter().all(|sample| *sample == 0.0));
}

#[test]
fn very_short_note_holds_until_50_ms_then_releases() {
    let (mut provider, handle) = loaded();
    provider.note_on(handle, "square_lead", 60, 100, 0);
    let attack = provider.render_block(handle, 480, RATE).unwrap(); // 10 ms, attack done
    let steady_peak = max_abs(&attack);
    assert!(steady_peak > 0.0);

    provider.note_off(handle, "square_lead", 60, 0);
    // 10 ms note: the 50 ms minimum holds the level for 40 ms after note_off.
    provider.render_block(handle, 960, RATE).unwrap(); // 0–20 ms after note_off
    let hold = provider.render_block(handle, 1200, RATE).unwrap(); // 20–45 ms
    let hold_peak = max_abs(&hold);
    assert!(
        (hold_peak - steady_peak).abs() <= 1e-3 * steady_peak,
        "note off must not decay during the 50 ms hold: {hold_peak} vs {steady_peak}"
    );

    // 40 ms hold + 80 ms release after note_off: settle by ~135 ms.
    let tail = provider.render_block(handle, 4320, RATE).unwrap();
    let settled = &tail[tail.len() - 960..];
    assert!(max_abs(settled) < 1e-6, "tail must settle");
}

#[test]
fn peak_follows_velocity() {
    let peak_for = |velocity: u8| {
        let (mut provider, handle) = loaded();
        provider.note_on(handle, "triangle_bass", 60, velocity, 0);
        max_abs(&provider.render_block(handle, 4800, RATE).unwrap())
    };
    assert!(peak_for(32) < peak_for(96));
    // `velocity / 127 * 0.22 * 0.9`, so 96/32 = 3.
    let ratio = peak_for(96) / peak_for(32);
    assert!((ratio - 3.0).abs() <= 1e-3, "velocity ratio {ratio}");
}

#[test]
fn zero_velocity_note_on_releases_instead_of_sounding() {
    let (mut provider, handle) = loaded();
    provider.note_on(handle, "square_lead", 60, 0, 0);
    let block = provider.render_block(handle, 480, RATE).unwrap();
    assert!(block.iter().all(|sample| *sample == 0.0));

    provider.note_on(handle, "square_lead", 60, 100, 0);
    provider.render_block(handle, 4800, RATE).unwrap();
    provider.note_on(handle, "square_lead", 60, 0, 0); // acts as note_off
    let tail = provider.render_block(handle, 7200, RATE).unwrap();
    let settled = &tail[tail.len() - 960..];
    assert!(
        max_abs(settled) < 1e-6,
        "zero velocity must release the voice"
    );
}

#[test]
fn gain_db_scales_the_voice() {
    let peak_for = |gain_db: f32| {
        let (mut provider, handle) = loaded();
        provider.set_param(handle, 0, "gain_db", gain_db);
        provider.note_on(handle, "triangle_bass", 60, 96, 0);
        max_abs(&provider.render_block(handle, 4800, RATE).unwrap())
    };
    // −6 dB is 0.5012×, so the peak ratio is 1.9953 ≈ 2.
    let ratio = peak_for(0.0) / peak_for(-6.0);
    let expected = 10.0f32.powf(6.0 / 20.0);
    assert!(
        (ratio - expected).abs() <= 1e-3,
        "gain ratio {ratio}, expected {expected}"
    );
}

#[test]
fn every_waveform_sounds_and_is_deterministic() {
    for preset in ["square_lead", "triangle_bass", "noise_perc"] {
        let render = || {
            let (mut provider, handle) = loaded();
            provider.note_on(handle, preset, 60, 100, 0);
            provider.render_block(handle, 1024, RATE).unwrap()
        };
        let first = render();
        assert!(max_abs(&first) > 0.0, "{preset} must sound");
        assert_eq!(first, render(), "{preset} must be deterministic");
    }
}

#[test]
fn waveforms_differ_from_each_other() {
    let render = |preset: &str| {
        let (mut provider, handle) = loaded();
        provider.note_on(handle, preset, 60, 100, 0);
        provider.render_block(handle, 512, RATE).unwrap()
    };
    let square = render("square_lead");
    let triangle = render("triangle_bass");
    let noise = render("noise_perc");
    assert!(noise.iter().all(|sample| sample.is_finite()));
    assert_ne!(square, triangle);
    assert_ne!(square, noise);
    assert_ne!(triangle, noise);
}

#[test]
fn block_splitting_stays_exact_across_release() {
    let render = |first: &[usize], second: &[usize]| {
        let (mut provider, handle) = loaded();
        provider.set_param(handle, 0, "gain_db", -3.0);
        provider.note_on(handle, "noise_perc", 60, 100, 0);
        let mut out = Vec::new();
        for frames in first {
            out.extend(provider.render_block(handle, *frames, RATE).unwrap());
        }
        provider.note_off(handle, "noise_perc", 60, 0);
        for frames in second {
            out.extend(provider.render_block(handle, *frames, RATE).unwrap());
        }
        out
    };
    let whole = render(&[1024], &[2048]);
    let split = render(&[512, 512], &[512, 512, 512, 512]);
    assert_eq!(whole.len(), split.len());
    for (a, b) in whole.iter().zip(&split) {
        assert!((a - b).abs() <= 1e-6, "{a} vs {b}");
    }
}

#[test]
fn block_splitting_is_sample_exact() {
    let render = |blocks: &[usize]| {
        let (mut provider, handle) = loaded();
        provider.note_on(handle, "square_lead", 64, 100, 0);
        provider.note_on(handle, "triangle_bass", 40, 90, 1);
        provider.set_param(handle, 1, "pan", 0.5);
        let mut out = Vec::new();
        for frames in blocks {
            out.extend(provider.render_block(handle, *frames, RATE).unwrap());
        }
        out
    };
    let whole = render(&[1024]);
    let split = render(&[512, 512]);
    assert_eq!(whole.len(), split.len());
    for (a, b) in whole.iter().zip(&split) {
        assert!((a - b).abs() <= 1e-6, "{a} vs {b}");
    }
}

#[test]
fn pan_balances_the_stereo_pair() {
    let block = |pan: f32| {
        let (mut provider, handle) = loaded();
        provider.set_param(handle, 0, "pan", pan);
        provider.note_on(handle, "square_lead", 60, 100, 0);
        provider.render_block(handle, 1024, RATE).unwrap()
    };

    let left = block(-1.0);
    assert!(channel_energy(&left, 2, 0) > channel_energy(&left, 2, 1));
    let right = block(1.0);
    assert!(channel_energy(&right, 2, 1) > channel_energy(&right, 2, 0));
}

#[test]
fn mono_output_ignores_pan() {
    let block = |pan: f32| {
        let mut manifest = synth_manifest();
        manifest["capabilities"]["channels"] = json!(1);
        let mut provider = BuiltinSynth::default();
        let handle = provider.load(&manifest).expect("mono synth loads");
        assert_eq!(provider.render_block(handle, 0, RATE).unwrap().len(), 0);
        provider.set_param(handle, 0, "pan", pan);
        provider.note_on(handle, "square_lead", 60, 100, 0);
        provider.render_block(handle, 512, RATE).unwrap()
    };
    assert_eq!(block(-1.0), block(1.0));
}

#[test]
fn chord_is_louder_than_one_note_and_polyphony_steals() {
    let chord = |pitches: &[u8]| {
        let (mut provider, handle) = loaded();
        for pitch in pitches {
            provider.note_on(handle, "square_lead", *pitch, 100, 0);
        }
        provider.render_block(handle, 4800, RATE).unwrap()
    };

    assert!(energy(&chord(&[60])) < energy(&chord(&[60, 64, 67])));

    // Fixture polyphony is 16: 17 voices must steal instead of panicking.
    let seventeen: Vec<u8> = (40..57).collect();
    let block = chord(&seventeen);
    assert!(max_abs(&block) > 0.0);
    assert!(block.iter().all(|sample| sample.is_finite()));
}

#[test]
fn sample_rate_and_block_size_can_change() {
    let (mut provider, handle) = loaded();
    provider.note_on(handle, "square_lead", 60, 100, 0);
    assert_eq!(provider.render_block(handle, 1, 44_100).unwrap().len(), 2);
    assert_eq!(provider.render_block(handle, 7, 8_000).unwrap().len(), 14);
    assert_eq!(provider.render_block(handle, 0, RATE).unwrap().len(), 0);
    assert_eq!(
        provider.render_block(handle, 64, 0).unwrap_err().code,
        "E_RENDER_FAILED"
    );
}

#[test]
fn load_rejects_bad_manifests() {
    let mut provider = BuiltinSynth::default();

    // A valid manifest of another type is not this provider's job.
    assert_eq!(
        provider.load(&sf2_manifest()).unwrap_err().code,
        "E_FORMAT_UNSUPPORTED"
    );

    let mut no_license = synth_manifest();
    no_license
        .as_object_mut()
        .expect("manifest is an object")
        .remove("license");
    assert_eq!(
        provider.load(&no_license).unwrap_err().code,
        "E_LICENSE_MISSING"
    );

    // Structurally broken input fails instead of panicking.
    assert!(provider.load(&json!({})).is_err());
    assert!(provider.list_presets(Handle::default()).is_empty());
}
