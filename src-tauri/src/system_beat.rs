use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{AppHandle, Emitter};

/// 轻量级低频（~35Hz–170Hz）节奏能量估算器：
/// 对混音后的单声道 PCM 样本做隔直高通 + 低通滤波，输出归一化能量 `0.0..=1.0`。
pub struct BassEnergyEstimator {
    hp_alpha: f32,
    lp_alpha: f32,
    prev_in: f32,
    hp_out: f32,
    lp_out: f32,
    sum_sq: f64,
    count: usize,
}

impl BassEnergyEstimator {
    pub fn new(sample_rate: u32) -> Self {
        let sr = (sample_rate.max(8_000)) as f32;
        let two_pi = std::f32::consts::TAU;
        let hp_rc = 1.0 / (two_pi * 35.0);
        let lp_rc = 1.0 / (two_pi * 170.0);
        let dt = 1.0 / sr;
        Self {
            hp_alpha: hp_rc / (hp_rc + dt),
            lp_alpha: dt / (lp_rc + dt),
            prev_in: 0.0,
            hp_out: 0.0,
            lp_out: 0.0,
            sum_sq: 0.0,
            count: 0,
        }
    }

    #[inline]
    pub fn push_sample(&mut self, mono: f32) {
        if !mono.is_finite() {
            return;
        }
        let hp = self.hp_alpha * (self.hp_out + mono - self.prev_in);
        self.prev_in = mono;
        self.hp_out = hp;
        self.lp_out += self.lp_alpha * (hp - self.lp_out);
        let v = self.lp_out as f64;
        self.sum_sq += v * v;
        self.count += 1;
    }

    pub fn push_silence(&mut self, frames: usize) {
        for _ in 0..frames.min(4_096) {
            self.push_sample(0.0);
        }
    }

    pub fn take_energy(&mut self) -> Option<f32> {
        if self.count == 0 {
            return None;
        }
        let rms = (self.sum_sq / (self.count as f64)).sqrt() as f32;
        self.sum_sq = 0.0;
        self.count = 0;
        if rms < 0.0025 {
            return Some(0.0);
        }
        // 将常规音乐听感音量下的低频 RMS 平滑映射到 0.0..1.0
        Some(((rms - 0.0025) * 4.5).clamp(0.0, 1.0))
    }
}

struct CaptureWorker {
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

/// 系统音频输出环回节拍采集器（用于跟随本机 QQ 音乐等外部点歌台播放器）。
#[derive(Default)]
pub struct SystemBeatCapture {
    worker: Mutex<Option<CaptureWorker>>,
}

impl SystemBeatCapture {
    pub fn set_enabled(&self, app: AppHandle, enabled: bool) -> Result<bool, String> {
        let mut guard = self.worker.lock().expect("system beat lock poisoned");
        if !enabled {
            if let Some(mut old) = guard.take() {
                old.stop.store(true, Ordering::Relaxed);
                if let Some(handle) = old.join.take() {
                    std::thread::spawn(move || {
                        let _ = handle.join();
                    });
                }
            }
            let _ = app.emit("system-beat-energy", json!({ "energy": 0.0_f32 }));
            return Ok(false);
        }

        if let Some(existing) = guard.as_ref() {
            if !existing.stop.load(Ordering::Relaxed)
                && existing.join.as_ref().is_some_and(|h| !h.is_finished())
            {
                return Ok(true);
            }
        }
        if let Some(mut old) = guard.take() {
            old.stop.store(true, Ordering::Relaxed);
            if let Some(handle) = old.join.take() {
                let _ = handle.join();
            }
        }

        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);
        let join = std::thread::Builder::new()
            .name("system-beat-loopback".to_owned())
            .spawn(move || {
                #[cfg(windows)]
                {
                    if let Err(err) = run_windows_loopback(&app, &stop_flag) {
                        eprintln!("[system_beat] WASAPI loopback stopped: {err}");
                    }
                }
                #[cfg(not(windows))]
                {
                    while !stop_flag.load(Ordering::Relaxed) {
                        std::thread::sleep(Duration::from_millis(120));
                    }
                }
                let _ = app.emit("system-beat-energy", json!({ "energy": 0.0_f32 }));
            })
            .map_err(|err| format!("启动系统音频律动采集线程失败：{err}"))?;

        *guard = Some(CaptureWorker {
            stop,
            join: Some(join),
        });
        Ok(true)
    }
}

impl Drop for SystemBeatCapture {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.worker.lock() {
            if let Some(mut old) = guard.take() {
                old.stop.store(true, Ordering::Relaxed);
                if let Some(handle) = old.join.take() {
                    let _ = handle.join();
                }
            }
        }
    }
}

#[cfg(windows)]
fn run_windows_loopback(app: &AppHandle, stop: &AtomicBool) -> Result<(), String> {
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator,
        AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK,
        WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
    };
    use windows::Win32::Media::KernelStreaming::{
        KSDATAFORMAT_SUBTYPE_PCM, WAVE_FORMAT_EXTENSIBLE,
    };
    use windows::Win32::Media::Multimedia::{
        KSDATAFORMAT_SUBTYPE_IEEE_FLOAT, WAVE_FORMAT_IEEE_FLOAT,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };

    const WAVE_FORMAT_PCM_TAG: u16 = 1;
    const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = WAVE_FORMAT_IEEE_FLOAT as u16;
    const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = WAVE_FORMAT_EXTENSIBLE as u16;

    struct ComScope;
    impl Drop for ComScope {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(|e| format!("CoInitializeEx failed: {e}"))?;
        let _com_scope = ComScope;

        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("MMDeviceEnumerator failed: {e}"))?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("GetDefaultAudioEndpoint failed: {e}"))?;
        let audio_client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Activate IAudioClient failed: {e}"))?;

        let mix_format_ptr = audio_client
            .GetMixFormat()
            .map_err(|e| format!("GetMixFormat failed: {e}"))?;
        if mix_format_ptr.is_null() {
            return Err("GetMixFormat returned null".to_owned());
        }

        struct FormatGuard(*mut WAVEFORMATEX);
        impl Drop for FormatGuard {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    unsafe { CoTaskMemFree(Some(self.0.cast())) };
                }
            }
        }
        let _fmt_guard = FormatGuard(mix_format_ptr);
        let wfx = &*mix_format_ptr;

        let channels = (wfx.nChannels.max(1)) as usize;
        let sample_rate = wfx.nSamplesPerSec.max(8_000);
        let bits_per_sample = wfx.wBitsPerSample;
        let bytes_per_sample = (bits_per_sample as usize).div_ceil(8).max(1);
        let block_align = (wfx.nBlockAlign as usize).max(channels * bytes_per_sample);

        let is_float = if wfx.wFormatTag == WAVE_FORMAT_IEEE_FLOAT_TAG {
            true
        } else if wfx.wFormatTag == WAVE_FORMAT_PCM_TAG {
            false
        } else if wfx.wFormatTag == WAVE_FORMAT_EXTENSIBLE_TAG {
            let ext = &*(mix_format_ptr.cast::<WAVEFORMATEXTENSIBLE>());
            let sub = std::ptr::read_unaligned(std::ptr::addr_of!(ext.SubFormat));
            if sub == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT {
                true
            } else if sub == KSDATAFORMAT_SUBTYPE_PCM {
                false
            } else {
                bits_per_sample == 32
            }
        } else {
            false
        };

        // 50ms shared-mode loopback buffer (100ns units)
        let buffer_duration_100ns = 500_000;
        audio_client
            .Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK,
                buffer_duration_100ns,
                0,
                mix_format_ptr,
                None,
            )
            .map_err(|e| format!("IAudioClient::Initialize failed: {e}"))?;

        let capture_client: IAudioCaptureClient = audio_client
            .GetService()
            .map_err(|e| format!("GetService IAudioCaptureClient failed: {e}"))?;

        audio_client
            .Start()
            .map_err(|e| format!("IAudioClient::Start failed: {e}"))?;

        struct ClientStartGuard<'a>(&'a IAudioClient);
        impl Drop for ClientStartGuard<'_> {
            fn drop(&mut self) {
                unsafe {
                    let _ = self.0.Stop();
                }
            }
        }
        let _start_guard = ClientStartGuard(&audio_client);

        let mut estimator = BassEnergyEstimator::new(sample_rate);
        let mut last_emit = Instant::now();
        let mut sent_zero_tail = false;

        while !stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(16));
            if stop.load(Ordering::Relaxed) {
                break;
            }

            loop {
                let packet_frames = match capture_client.GetNextPacketSize() {
                    Ok(n) => n,
                    Err(_) => break,
                };
                if packet_frames == 0 {
                    break;
                }

                let mut data_ptr: *mut u8 = std::ptr::null_mut();
                let mut frames_read: u32 = 0;
                let mut flags: u32 = 0;
                if capture_client
                    .GetBuffer(&mut data_ptr, &mut frames_read, &mut flags, None, None)
                    .is_err()
                {
                    break;
                }

                let n_frames = frames_read as usize;
                let is_silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0 || data_ptr.is_null();
                if is_silent || n_frames == 0 {
                    estimator.push_silence(n_frames.max(64));
                } else {
                    let byte_len = n_frames * block_align;
                    let slice = std::slice::from_raw_parts(data_ptr, byte_len);
                    for frame_bytes in slice.chunks_exact(block_align) {
                        let mut acc = 0.0_f32;
                        for ch in 0..channels {
                            let start = ch * bytes_per_sample;
                            let sample = if is_float && bits_per_sample == 32 && start + 4 <= frame_bytes.len() {
                                f32::from_le_bytes(frame_bytes[start..start + 4].try_into().unwrap_or([0; 4]))
                            } else if !is_float && bits_per_sample == 16 && start + 2 <= frame_bytes.len() {
                                i16::from_le_bytes(frame_bytes[start..start + 2].try_into().unwrap_or([0; 2])) as f32
                                    / 32768.0
                            } else {
                                0.0
                            };
                            acc += sample;
                        }
                        estimator.push_sample(acc / (channels as f32));
                    }
                }

                let _ = capture_client.ReleaseBuffer(frames_read);
            }

            if last_emit.elapsed() >= Duration::from_millis(38) {
                last_emit = Instant::now();
                if let Some(energy) = estimator.take_energy() {
                    if energy <= 0.001 {
                        if !sent_zero_tail {
                            sent_zero_tail = true;
                            let _ = app.emit("system-beat-energy", json!({ "energy": 0.0_f32 }));
                        }
                    } else {
                        sent_zero_tail = false;
                        let _ = app.emit("system-beat-energy", json!({ "energy": energy }));
                    }
                }
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::BassEnergyEstimator;

    fn sine_energy(freq_hz: f32, amp: f32) -> f32 {
        let sr = 48_000;
        let mut est = BassEnergyEstimator::new(sr);
        for i in 0..4_800 {
            let t = (i as f32) / (sr as f32);
            est.push_sample((std::f32::consts::TAU * freq_hz * t).sin() * amp);
        }
        est.take_energy().unwrap_or(0.0)
    }

    #[test]
    fn bass_estimator_detects_bass_and_rejects_silence_and_treble() {
        let mut silence = BassEnergyEstimator::new(48_000);
        silence.push_silence(2_048);
        assert_eq!(silence.take_energy().unwrap_or(1.0), 0.0);

        let bass = sine_energy(90.0, 0.35);
        let treble = sine_energy(2_500.0, 0.35);
        assert!(bass > 0.3, "expected bass energy > 0.3, got {bass}");
        assert!(
            treble < bass * 0.25,
            "expected treble ({treble}) << bass ({bass})"
        );
    }
}
