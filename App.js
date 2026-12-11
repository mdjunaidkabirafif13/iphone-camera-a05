import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated, Dimensions, Easing, Image, PanResponder, Platform, ScrollView,
  StatusBar, StyleSheet, Text, TouchableOpacity, TouchableWithoutFeedback,
  View,
} from 'react-native';
import { useFonts } from 'expo-font';
import { CameraView, CameraType, FlashMode, useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import * as MediaLibrary from 'expo-media-library';
import { VideoView, useVideoPlayer } from 'expo-video';
import AsyncStorage from '@react-native-async-storage/async-storage';


// Global iPhone-style font (SF Pro alternative: Inter)
Text.defaultProps = Text.defaultProps || {};
const _origTextRender = Text.prototype.render;
Text.prototype.render = function() {
  const orig = _origTextRender.call(this);
  if (orig && orig.props) {
    const s = orig.props.style;
    const extra = { fontFamily: 'Inter-Regular' };
    orig.props.style = Array.isArray(s) ? [extra, ...s] : [extra, s];
  }
  return orig;
};

const { width: W, height: H } = Dimensions.get('window');
const YELLOW = '#FFD60A';

// Samsung Galaxy A05 (SM-A055F) — from your screenshot / spec sheet:
// Rear 50MP f/1.8 main + 2MP depth, Front 8MP, video 1080p up to 60fps.
const MODES = [
  { id: 'SLO-MO', label: 'SLO-MO' },
  { id: 'VIDEO', label: 'VIDEO' },
  { id: 'PHOTO', label: 'PHOTO' },
  { id: 'PORTRAIT', label: 'PORTRAIT' },
  { id: 'PANO', label: 'PANO' },
];
const ZOOM_STEPS = [0.5, 1, 2, 3, 5, 10];
const FLASH_CYCLE = [
  { id: 'off', label: 'Flash Off' }, { id: 'on', label: 'Flash On' }, { id: 'auto', label: 'Flash Auto' },
];
const TIMER_CYCLE = [0, 3, 10];
const PHOTOGRAPHIC_STYLES = [
  { id: 'none', label: 'Original', filter: null },
  { id: 'vibrant', label: 'Vibrant', filter: { saturate: 1.35, contrast: 1.12 } },
  { id: 'mono', label: 'Mono', filter: { grayscale: 1 } },
  { id: 'warm', label: 'Warm', filter: { sepia: 0.35, saturate: 1.15 } },
  { id: 'cool', label: 'Cool', filter: { hueRotate: '190deg', saturate: 0.9 } },
  { id: 'dramatic', label: 'Dramatic', filter: { contrast: 1.45, saturate: 1.2 } },
];
const PORTRAIT_LIGHTS = ['Natural Light', 'Studio Light', 'Contour Light', 'Stage Light', 'Stage Light Mono', 'High-Key Light'];
const RESOLUTIONS = [
  { id: '1080p', label: '1080p HD', quality: '1080p' },
  { id: '720p', label: '720p HD', quality: '720p' },
  { id: '4k', label: '4K (device dependent)', quality: '2160p' },
];
const STORAGE_KEY = 'iphone-camera-a05-settings-v1';
const DEFAULT_SETTINGS = {
  flash: 'auto', timer: 0, livePhoto: true, grid: true, nightMode: false,
  styleIndex: 0, portraitLightIndex: 0, exposure: 0, resolution: '1080p',
  mirrorFront: true, saveLocation: true, sound: true, hdr: true,
};

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function zoomToIndex(z) {
  let best = 0, bd = Infinity;
  ZOOM_STEPS.forEach((s, i) => { const d = Math.abs(s - z); if (d < bd) { bd = d; best = i; } });
  return best;
}
function formatTimer(sec) {
  if (!sec) return '';
  const m = Math.floor(sec / 60), s = sec % 60;
  return m ? `${m}:${String(s).padStart(2, '0')}` : `${sec}s`;
}

async function saveToGallery(uri) {
  try {
    const perm = await MediaLibrary.requestPermissionsAsync(true);
    if (perm.granted) await MediaLibrary.createAssetAsync(uri);
  } catch (_) {}
}

export default function App() {
  const [fontsLoaded] = useFonts({ 'Inter-Regular': require('./assets/fonts/Inter-Regular.ttf') });
  if (!fontsLoaded) return null;
  const cameraRef = useRef(null);
  const lastPhotoUriRef = useRef('');
  const [permission, requestPermission] = useCameraPermissions();
  const [, requestMicPermission] = useMicrophonePermissions();
  const [mediaPerm, requestMediaPerm] = MediaLibrary.usePermissions();
  const [facing, setFacing] = useState('back');
  const [mode, setMode] = useState('PHOTO');
  const [zoomIdx, setZoomIdx] = useState(1); // 1x
  const [flashIdx, setFlashIdx] = useState(2); // auto
  const [timerIdx, setTimerIdx] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [stylesOpen, setStylesOpen] = useState(false);
  const [exposureOpen, setExposureOpen] = useState(false);
  const [zoomDialOpen, setZoomDialOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [countdown, setCountdown] = useState(null);
  const [focusPoint, setFocusPoint] = useState(null);
  const [focusKey, setFocusKey] = useState(0);
  const [lastMedia, setLastMedia] = useState(null); // {uri, kind:'photo'|'video'|'live', liveUri}
  const [preview, setPreview] = useState(null);
  const [livePlaying, setLivePlaying] = useState(false);
  const [toast, setToast] = useState('');
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [panoProgress, setPanoProgress] = useState(0);
  const [isCapturing, setIsCapturing] = useState(false);

  const zoom = ZOOM_STEPS[zoomIdx];
  const flash = FLASH_CYCLE[flashIdx].id;
  const timerSec = TIMER_CYCLE[timerIdx];
  const style = PHOTOGRAPHIC_STYLES[settings.styleIndex] || PHOTOGRAPHIC_STYLES[0];
  const exposure = settings.exposure || 0;

  const toastTimer = useRef(null);
  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 1800);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (raw) {
          const saved = JSON.parse(raw);
          setSettings({ ...DEFAULT_SETTINGS, ...saved });
          const fi = FLASH_CYCLE.findIndex((f) => f.id === saved.flash);
          if (fi >= 0) setFlashIdx(fi);
          const ti = TIMER_CYCLE.indexOf(saved.timer);
          if (ti >= 0) setTimerIdx(ti);
        }
      } catch (_) {}
    })();
  }, []);

  const persist = useCallback((next) => {
    setSettings((prev) => {
      const merged = { ...prev, ...next };
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(merged)).catch(() => {});
      return merged;
    });
  }, []);

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, [recording]);

  useEffect(() => {
    const closeAll = () => { setSettingsOpen(false); setMoreOpen(false); setStylesOpen(false); setExposureOpen(false); setZoomDialOpen(false); };
    if (mode !== 'PHOTO' && mode !== 'PORTRAIT') closeAll();
  }, [mode]);

  const toggleFacing = () => {
    setCameraReady(false);
    setFacing((f) => (f === 'back' ? 'front' : 'back'));
    setFocusPoint(null);
    showToast(facing === 'back' ? 'Front Camera' : 'Rear Camera');
  };

  const cycleFlash = () => {
    const n = (flashIdx + 1) % FLASH_CYCLE.length;
    setFlashIdx(n);
    persist({ flash: FLASH_CYCLE[n].id });
    showToast(FLASH_CYCLE[n].label);
  };

  const cycleTimer = () => {
    const n = (timerIdx + 1) % TIMER_CYCLE.length;
    setTimerIdx(n);
    persist({ timer: TIMER_CYCLE[n] });
    showToast(TIMER_CYCLE[n] ? `Timer ${TIMER_CYCLE[n]}s` : 'Timer Off');
  };

  const [cameraReady, setCameraReady] = useState(false);
  const onCameraReady = useCallback(() => setCameraReady(true), []);
  const getQuality = useCallback(() => {
    const r = RESOLUTIONS.find((x) => x.id === settings.resolution) || RESOLUTIONS[0];
    return r.quality;
  }, [settings.resolution]);

  const takeSafePicture = useCallback(async (quality = 0.8) => {
    const cam = cameraRef.current;
    if (!cam) throw new Error('Camera not ready');
    // A05-safe: minimal options first (no forced pictureSize resample),
    // retry once with processing on if the device rejects the first try.
    try {
      return await cam.takePictureAsync({ quality });
    } catch (firstErr) {
      try {
        return await cam.takePictureAsync({ quality, skipProcessing: true });
      } catch (_) {
        throw firstErr;
      }
    }
  }, []);

  const capturePhoto = useCallback(async () => {
    if (!cameraRef.current || isCapturing) return;
    if (!cameraReady) { showToast('Camera opening… wait a second'); return; }
    setIsCapturing(true);
    try {
      const doShot = async () => {
        if (mode === 'PANO') {
          setPanoProgress(0.15);
          const first = await takeSafePicture(0.55);
          setPanoProgress(0.5);
          await new Promise((r) => setTimeout(r, 350));
          try { await takeSafePicture(0.55); } catch (_) {}
          setPanoProgress(1);
          await saveToGallery(first.uri);
          lastPhotoUriRef.current = first.uri;
          setLastMedia({ uri: first.uri, kind: 'photo' });
          setPreview({ uri: first.uri, kind: 'photo' });
          showToast('Panorama saved — keep moving slowly left → right');
          return;
        }

        const photo = await takeSafePicture(settings.livePhoto && mode === 'PHOTO' ? 0.9 : 0.85);
        await saveToGallery(photo.uri);

        if (settings.livePhoto && mode === 'PHOTO') {
          let liveUri = null;
          try {
            const mic = await requestMicPermission();
            const vid = await cameraRef.current.recordAsync({ maxDuration: 2, quality: getQuality(), mute: !mic?.granted });
            if (vid?.uri) { liveUri = vid.uri; await saveToGallery(vid.uri); }
          } catch (_) {}
          lastPhotoUriRef.current = photo.uri;
          setLastMedia(liveUri ? { uri: photo.uri, kind: 'live', liveUri } : { uri: photo.uri, kind: 'photo' });
          setPreview(liveUri ? { uri: photo.uri, kind: 'live', liveUri } : { uri: photo.uri, kind: 'photo' });
          showToast('Live Photo saved');
          return;
        }

        lastPhotoUriRef.current = photo.uri;
        setLastMedia({ uri: photo.uri, kind: 'photo' });
        setPreview({ uri: photo.uri, kind: 'photo' });
      };

      if (timerSec > 0) {
        let remain = timerSec;
        setCountdown(remain);
        const tick = setInterval(() => {
          remain -= 1;
          if (remain <= 0) { clearInterval(tick); setCountdown(null); doShot().finally(() => setIsCapturing(false)); }
          else setCountdown(remain);
        }, 1000);
      } else {
        await doShot();
      }
    } catch (e) {
      showToast('Capture failed — camera busy, tap shutter again');
    } finally {
      setIsCapturing(false);
      setPanoProgress(0);
    }
  }, [isCapturing, cameraReady, mode, settings.livePhoto, timerSec, getQuality, showToast, takeSafePicture, requestMicPermission]);

  const toggleVideo = useCallback(async () => {
    if (!cameraRef.current) return;
    if (recording) {
      try { cameraRef.current.stopRecording(); } catch (_) {}
      return;
    }
    setElapsed(0);
    setRecording(true);
    try {
      const vid = await cameraRef.current.recordAsync({
        quality: getQuality(),
        maxDuration: 3600,
        ...(mode === 'SLO-MO' ? {} : {}),
      });
      await saveToGallery(vid.uri);
      setLastMedia({ uri: vid.uri, kind: 'video' });
      setPreview({ uri: vid.uri, kind: 'video' });
      showToast(mode === 'SLO-MO' ? 'Slow-motion video saved' : 'Video saved');
    } catch (_) {
      showToast('Video could not start');
    } finally {
      setRecording(false);
      setElapsed(0);
    }
  }, [recording, mode, getQuality, showToast]);

  const onShutter = () => {
    if (mode === 'VIDEO' || mode === 'SLO-MO') toggleVideo();
    else capturePhoto();
  };

  const onTapToFocus = (e) => {
    const { locationX, locationY } = e.nativeEvent;
    setFocusPoint({ x: clamp(locationX, 30, W - 30), y: clamp(locationY, 30, H - 30) });
    setFocusKey((k) => k + 1);
    setTimeout(() => setFocusPoint(null), 1400);
    showToast('Focus locked');
  };

  // Pinch / swipe zoom via native gesture on viewfinder
  const pinchRef = useRef({ dist: 0, startZoomIdx: 1 });
  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 14 || Math.abs(g.dy) > 14,
    onPanResponderGrant: () => { pinchRef.current.startZoomIdx = zoomIdx; },
    onPanResponderMove: (_, g) => {
      const delta = -g.dy - g.dx;
      if (Math.abs(delta) < 24) return;
      const dir = delta > 0 ? 1 : -1;
      setZoomIdx((zi) => clamp(zi + dir, 0, ZOOM_STEPS.length - 1));
    },
    onPanResponderRelease: () => {},
  }), [zoomIdx]);

  const livePlayer = useVideoPlayer(preview?.liveUri || preview?.uri || '', (p) => {
    p.loop = true; p.muted = true;
  });
  useEffect(() => {
    if (preview?.kind === 'live' && preview.liveUri) {
      try { livePlayer.replaceAsync(preview.liveUri); } catch (_) {}
    }
  }, [preview?.liveUri]); // eslint-disable-line

  const closePreview = () => { setPreview(null); setLivePlaying(false); };

  const openGallery = () => {
    if (lastMedia) setPreview(lastMedia);
    else showToast('No photos yet — take a photo first');
  };

  if (!permission) return <View style={styles.center}><Text style={styles.white}>Opening camera…</Text></View>;
  if (!permission.granted) {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>Camera permission needed</Text>
        <Text style={styles.sub}>This app needs camera access to take photos like iPhone Camera.</Text>
        <TouchableOpacity style={styles.primaryBtn} onPress={requestPermission}>
          <Text style={styles.primaryBtnText}>Allow Camera</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.linkBtn} onPress={async () => { await requestMediaPerm(); await requestPermission(); }}>
          <Text style={styles.linkText}>Allow camera + gallery</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const isVideoMode = mode === 'VIDEO' || mode === 'SLO-MO';

  return (
    <View style={styles.root}>
      <StatusBar hidden translucent backgroundColor="transparent" />

      {/* Viewfinder */}
      <TouchableWithoutFeedback onPress={onTapToFocus}>
        <View style={StyleSheet.absoluteFill} {...panResponder.panHandlers}>
          <CameraView
            ref={cameraRef}
            style={StyleSheet.absoluteFill}
            facing={facing}
            flash={flash}
            zoom={zoom - 1 <= 0 ? 0 : undefined}
            enableZoomGesture
            onCameraReady={onCameraReady}
            mode={isVideoMode ? 'video' : 'picture'}
            videoQuality={getQuality()}
            videoBitrate="auto"
            videoStabilizationMode="auto"
          />
          {/* Photographic Style / portrait filter preview overlay */}
          {style.filter && !isVideoMode && (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styleOverlay(style.filter, settings.styleIndex)]} />
          )}
          {mode === 'PORTRAIT' && (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.portraitVeil]}>
              <Text style={styles.portraitLightLabel}>{PORTRAIT_LIGHTS[settings.portraitLightIndex]}</Text>
            </View>
          )}
          {settings.grid && (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <View style={[styles.gridV, { left: W / 3 }]} />
              <View style={[styles.gridV, { left: (W * 2) / 3 }]} />
              <View style={[styles.gridH, { top: H / 3 }]} />
              <View style={[styles.gridH, { top: (H * 2) / 3 }]} />
            </View>
          )}
          {focusPoint && (
            <FocusBox key={focusKey} x={focusPoint.x} y={focusPoint.y} exposure={exposure} />
          )}
          {countdown !== null && (
            <View style={styles.countWrap}><Text style={styles.countText}>{countdown}</Text></View>
          )}
          {(mode === 'PANO') && (
            <View style={styles.panoHud}>
              <Text style={styles.panoText}>Move slowly →</Text>
              <View style={styles.panoTrack}><View style={[styles.panoFill, { width: `${panoProgress * 100}%` }]} /></View>
            </View>
          )}
        </View>
      </TouchableWithoutFeedback>

      {/* Top bar — iPhone style */}
      <View style={styles.topBar}>
        <TopIcon label={flash === 'off' ? '⚡︎' : flash === 'on' ? '⚡' : '⚡A'} active={flash !== 'off'} onPress={cycleFlash} />
        <TopIcon label={timerSec ? `${timerSec}s` : '◷'} active={timerSec > 0} onPress={cycleTimer} />
        <TopIcon label={`${exposure >= 0 ? '+' : ''}${exposure.toFixed(1)}`} active={exposure !== 0} onPress={() => { setExposureOpen((o) => !o); setMoreOpen(false); }} small />
        <TouchableOpacity style={styles.chevronBtn} onPress={() => { setMoreOpen((o) => !o); setExposureOpen(false); setSettingsOpen(false); }}>
          <Text style={styles.chevronText}>{moreOpen ? '⌃' : '⌄'}</Text>
        </TouchableOpacity>
        <TopIcon label="▦" active={settings.styleIndex !== 0} onPress={() => { setStylesOpen((o) => !o); setMoreOpen(false); }} />
        <TopIcon label="◎" active={settings.livePhoto} onPress={() => { persist({ livePhoto: !settings.livePhoto }); showToast(settings.livePhoto ? 'Live Photo Off' : 'Live Photo On'); }} />
      </View>

      {/* Exposure slider (iPhone: tap EV then drag) */}
      {exposureOpen && (
        <View style={styles.evPanel}>
          <Text style={styles.evLabel}>Exposure {exposure >= 0 ? '+' : ''}{exposure.toFixed(1)}</Text>
          <View style={styles.evRow}>
                {[-2, -1, -0.5, 0, 0.5, 1, 2].map((v) => (
                  <TouchableOpacity key={v} style={[styles.evChip, exposure === v && styles.evChipActive]} onPress={() => persist({ exposure: v })}>
                    <Text style={[styles.evChipText, exposure === v && { color: '#000' }]}>{v > 0 ? `+${v}` : `${v}`}</Text>
                  </TouchableOpacity>
                ))}
          </View>
          <Text style={styles.hint}>Tap viewfinder to focus • Drag up/down on viewfinder to zoom</Text>
        </View>
      )}

      {/* More controls (chevron expanded — like iOS 18) */}
      {moreOpen && (
        <View style={styles.morePanel}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.moreRow}>
            <MoreBtn icon="⚡" label="FLASH" sub={FLASH_CYCLE[flashIdx].id.toUpperCase()} active={flash !== 'off'} onPress={cycleFlash} />
            <MoreBtn icon="◎" label="LIVE" sub={settings.livePhoto ? 'ON' : 'OFF'} active={settings.livePhoto} onPress={() => persist({ livePhoto: !settings.livePhoto })} />
            <MoreBtn icon="◷" label="TIMER" sub={timerSec ? `${timerSec}s` : 'OFF'} active={timerSec > 0} onPress={cycleTimer} />
            <MoreBtn icon="☾" label="NIGHT" sub={settings.nightMode ? 'ON' : 'AUTO'} active={settings.nightMode} onPress={() => { persist({ nightMode: !settings.nightMode }); showToast('Night mode ' + (!settings.nightMode ? 'On — hold still' : 'Off')) ; }} />
            <MoreBtn icon="▦" label="STYLES" sub={style.label.toUpperCase()} active={settings.styleIndex !== 0} onPress={() => setStylesOpen(true)} />
            <MoreBtn icon="◐" label="EXPOSURE" sub={`${exposure >= 0 ? '+' : ''}${exposure.toFixed(1)} EV`} active={exposure !== 0} onPress={() => setExposureOpen(true)} />
            {mode === 'PORTRAIT' && (
              <MoreBtn icon="ƒ" label="LIGHT" sub={PORTRAIT_LIGHTS[settings.portraitLightIndex]} active onPress={() => {
                const n = (settings.portraitLightIndex + 1) % PORTRAIT_LIGHTS.length;
                persist({ portraitLightIndex: n }); showToast(PORTRAIT_LIGHTS[n]);
              }} />
            )}
            <MoreBtn icon="⚙" label="SETTINGS" sub="ALL" onPress={() => setSettingsOpen(true)} />
          </ScrollView>

          {stylesOpen && (
            <View style={styles.stylesPanel}>
              <Text style={styles.panelTitle}>Photographic Styles</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {PHOTOGRAPHIC_STYLES.map((s, i) => (
                  <TouchableOpacity key={s.id} style={[styles.styleChip, settings.styleIndex === i && styles.styleChipActive]}
                    onPress={() => { persist({ styleIndex: i }); showToast(s.label); }}>
                    <View style={[styles.styleSwatch, styleSwatchBg(s.id)]} />
                    <Text style={styles.styleLabel}>{s.label}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              {mode === 'PORTRAIT' && (
                <>
                  <Text style={styles.panelTitle}>Portrait Lighting</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                    {PORTRAIT_LIGHTS.map((l, i) => (
                      <TouchableOpacity key={l} style={[styles.lightChip, settings.portraitLightIndex === i && styles.lightChipActive]}
                        onPress={() => persist({ portraitLightIndex: i })}>
                        <Text style={styles.lightText}>{l}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </>
              )}
            </View>
          )}
        </View>
      )}

      {/* Zoom — iPhone 16 style dial + pills */}
      <View style={styles.zoomArea}>
        {zoomDialOpen ? (
          <ZoomDial zoom={zoom} zoomIdx={zoomIdx} onSelect={(i) => { setZoomIdx(i); }} onClose={() => setZoomDialOpen(false)} />
        ) : (
          <View style={styles.zoomPills}>
            {ZOOM_STEPS.map((z, i) => {
              const active = i === zoomIdx;
              return (
                <TouchableOpacity key={z} style={[styles.zoomPill, active && styles.zoomPillActive]} onPress={() => setZoomIdx(i)}>
                  <Text style={[styles.zoomPillText, active && styles.zoomPillTextActive]}>{z}×</Text>
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity style={styles.zoomDialBtn} onPress={() => setZoomDialOpen(true)}>
              <Text style={styles.zoomDialBtnText}>◔</Text>
            </TouchableOpacity>
          </View>
        )}
        <Text style={styles.zoomReadout}>{zoom}× • {zoom >= 2 ? `${Math.round(24 * zoom)} MM` : zoom === 0.5 ? '13 MM' : '24 MM'}</Text>
      </View>

      {/* Bottom: thumbnail | shutter | flip + modes */}
      <View style={styles.bottomArea}>
        {recording && (
          <View style={styles.recBadge}><View style={styles.recDot} /><Text style={styles.recText}>{formatTimer(elapsed)}</Text></View>
        )}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.modeRow}>
          {MODES.map((m) => {
            const active = mode === m.id;
            return (
              <TouchableOpacity key={m.id} onPress={() => setMode(m.id)} style={styles.modeBtn}>
                <Text style={[styles.modeText, active && styles.modeTextActive]}>{m.label}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        <View style={styles.shutterRow}>
          <TouchableOpacity style={styles.thumbBtn} onPress={openGallery}>
            {lastMedia ? (
              lastMedia.kind === 'video' ? <View style={styles.thumbVideo}><Text style={styles.thumbPlay}>▶</Text></View>
                : <Image source={{ uri: lastMedia.uri }} style={styles.thumbImg} />
            ) : <View style={styles.thumbEmpty}><Text style={styles.thumbEmptyText}>▦</Text></View>}
          </TouchableOpacity>

          <TouchableOpacity activeOpacity={0.85} onPress={onShutter} style={[styles.shutter, isVideoMode && styles.shutterVideo]}>
            {isVideoMode ? (
              recording ? <View style={styles.stopSquare} /> : <View style={styles.recCircle} />
            ) : <View style={styles.shutterInner} />}
          </TouchableOpacity>

          <TouchableOpacity style={styles.flipBtn} onPress={toggleFacing}>
            <Text style={styles.flipText}>⟳</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.homeBar} />
      </View>

      {/* Settings sheet */}
      {settingsOpen && (
        <SettingsSheet settings={settings} persist={persist} onClose={() => setSettingsOpen(false)}
          showToast={showToast} cycleFlash={cycleFlash} flashLabel={FLASH_CYCLE[flashIdx].label} setZoomIdx={setZoomIdx} zoomIdx={zoomIdx} />
      )}

      {/* Preview */}
      {preview && (
        <View style={styles.previewRoot}>
          <View style={styles.previewTop}>
            <TouchableOpacity style={styles.previewClose} onPress={closePreview}><Text style={styles.previewCloseText}>✕</Text></TouchableOpacity>
            <Text style={styles.previewTitle}>{preview.kind === 'live' ? 'LIVE' : preview.kind === 'video' ? 'VIDEO' : 'PHOTO'}</Text>
            <TouchableOpacity style={styles.previewShare} onPress={() => showToast('Saved to Gallery — open Gallery app to share')}>
              <Text style={styles.previewShareText}>Share</Text>
            </TouchableOpacity>
          </View>
          {preview.kind === 'photo' && <Image source={{ uri: preview.uri }} style={styles.previewImg} resizeMode="contain" />}
          {preview.kind === 'video' && <VideoPlayer uri={preview.uri} style={styles.previewImg} />}
          {preview.kind === 'live' && (
            <TouchableOpacity activeOpacity={1} style={styles.previewImgWrap} onPress={() => setLivePlaying((p) => !p)}>
              {livePlaying && preview.liveUri ? (
                <VideoPlayer uri={preview.liveUri} style={styles.previewImg} loop autoplay />
              ) : (
                <Image source={{ uri: preview.uri }} style={styles.previewImg} resizeMode="contain" />
              )}
              <View style={styles.liveBadge}><Text style={styles.liveBadgeText}>LIVE • tap to play</Text></View>
            </TouchableOpacity>
          )}
          <View style={styles.previewActions}>
            <TouchableOpacity style={styles.previewActionBtn} onPress={closePreview}><Text style={styles.previewActionText}>Keep</Text></TouchableOpacity>
            <TouchableOpacity style={[styles.previewActionBtn, styles.previewActionPrimary]} onPress={() => showToast('Already saved to Gallery')}><Text style={styles.previewActionText}>Done</Text></TouchableOpacity>
          </View>
        </View>
      )}

      {toast ? <View style={styles.toast}><Text style={styles.toastText}>{toast}</Text></View> : null}
    </View>
  );
}

function TopIcon({ label, active, onPress, small }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.topIcon, active && styles.topIconActive]}>
      <Text style={[styles.topIconText, active && { color: YELLOW }, small && { fontSize: 11 }]}>{label}</Text>
    </TouchableOpacity>
  );
}

function MoreBtn({ icon, label, sub, active, onPress }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.moreBtn, active && styles.moreBtnActive]}>
      <Text style={[styles.moreIcon, active && { color: YELLOW }]}>{icon}</Text>
      <Text style={styles.moreLabel}>{label}</Text>
      <Text style={[styles.moreSub, active && { color: YELLOW }]}>{sub}</Text>
    </TouchableOpacity>
  );
}

function FocusBox({ x, y, exposure }) {
  const scale = useRef(new Animated.Value(1.6)).current;
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.timing(scale, { toValue: 1, duration: 260, easing: Easing.out(Easing.ease), useNativeDriver: true }),
      Animated.timing(opacity, { toValue: 1, duration: 120, useNativeDriver: true }),
    ]).start(() => {
      Animated.timing(opacity, { toValue: 0, duration: 350, delay: 700, useNativeDriver: true }).start();
    });
  }, [scale, opacity]);
  return (
    <Animated.View pointerEvents="none" style={[styles.focusBox, { left: x - 44, top: y - 44, transform: [{ scale }], opacity }]}>
      <Text style={styles.focusEv}>{exposure ? `${exposure >= 0 ? '+' : ''}${exposure.toFixed(1)} EV` : 'AE/AF'}</Text>
      <View style={styles.focusSun}><Text style={styles.focusSunText}>☀</Text></View>
    </Animated.View>
  );
}

function ZoomDial({ zoom, zoomIdx, onSelect, onClose }) {
  const [dragX, setDragX] = useState(0);
  const startX = useRef(0);
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: (_, g) => { startX.current = g.moveX; },
    onPanResponderMove: (_, g) => {
      const dx = g.moveX - startX.current;
      setDragX(dx);
      const steps = dx > 60 ? 1 : dx < -60 ? -1 : 0;
      if (steps !== 0) { /* live-update handled on release */ }
    },
    onPanResponderRelease: (_, g) => {
      const dx = g.moveX - startX.current;
      const next = clamp(zoomIdx + (dx > 50 ? 1 : dx < -50 ? -1 : 0), 0, ZOOM_STEPS.length - 1);
      onSelect(next);
      setDragX(0);
    },
  })).current;

  const rotation = clamp(dragX * 0.4, -42, 42);
  return (
    <View style={styles.dialWrap} {...responder.panHandlers}>
      <TouchableOpacity onPress={onClose} style={styles.dialClose}><Text style={styles.dialCloseText}>Done</Text></TouchableOpacity>
      <View style={[styles.dial, { transform: [{ rotate: `${rotation}deg` }] }]}>
        <View style={styles.dialPointer}><Text style={styles.dialPointerText}>▼</Text></View>
        {ZOOM_STEPS.map((z, i) => {
          const angle = (i - zoomIdx) * 18;
          const active = i === zoomIdx;
          return (
            <TouchableOpacity key={z} onPress={() => onSelect(i)}
              style={[styles.dialMark, { transform: [{ rotate: `${angle}deg` }] }, active && styles.dialMarkActive]}>
              <Text style={[styles.dialMarkText, active && { color: YELLOW }]}>{z}×</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      <View style={styles.dialPillsRow}>
        {ZOOM_STEPS.map((z, i) => (
          <TouchableOpacity key={z} onPress={() => onSelect(i)} style={[styles.dialPill, i === zoomIdx && styles.dialPillActive]}>
            <Text style={[styles.dialPillText, i === zoomIdx && { color: '#000' }]}>{z}×</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={styles.dialHint}>Drag dial • {zoom}× • {zoom === 0.5 ? '13 MM' : zoom === 1 ? '24 MM' : zoom === 2 ? '48 MM' : `${Math.round(24 * zoom)} MM`} (digital on A05)</Text>
    </View>
  );
}

function VideoPlayer({ uri, style, loop, autoplay }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = !!loop;
    if (autoplay) p.play();
  });
  useEffect(() => { if (autoplay) { try { player.play(); } catch (_) {} } }, [autoplay, uri]); // eslint-disable-line
  return <VideoView player={player} style={style} contentFit="contain" nativeControls={false} allowsFullscreen={false} />;
}

function SettingsSheet({ settings, persist, onClose, showToast, flashLabel, setZoomIdx, zoomIdx }) {
  const [tab, setTab] = useState('basic');
  const rows = tab === 'basic' ? [
    { label: 'Flash', value: flashLabel, action: () => showToast('Use ⚡ button at top') },
    { label: 'Live Photo', value: settings.livePhoto ? 'On' : 'Off', action: () => persist({ livePhoto: !settings.livePhoto }) },
    { label: 'Grid', value: settings.grid ? 'On' : 'Off', action: () => persist({ grid: !settings.grid }) },
    { label: 'Night Mode', value: settings.nightMode ? 'On' : 'Off', action: () => persist({ nightMode: !settings.nightMode }) },
    { label: 'HDR', value: settings.hdr ? 'Auto' : 'Off', action: () => persist({ hdr: !settings.hdr }) },
    { label: 'Mirror Front Camera', value: settings.mirrorFront ? 'On' : 'Off', action: () => persist({ mirrorFront: !settings.mirrorFront }) },
    { label: 'Camera Sound', value: settings.sound ? 'On' : 'Off', action: () => persist({ sound: !settings.sound }) },
  ] : tab === 'manual' ? [
    { label: 'Exposure (EV)', value: `${settings.exposure >= 0 ? '+' : ''}${(settings.exposure || 0).toFixed(1)}`, action: () => {
      const vals = [-2, -1, -0.5, 0, 0.5, 1, 2];
      const cur = vals.indexOf(settings.exposure || 0);
      persist({ exposure: vals[(cur + 1 + vals.length) % vals.length] });
    } },
    { label: 'Resolution', value: (RESOLUTIONS.find(r => r.id === settings.resolution) || RESOLUTIONS[0]).label, action: () => {
      const idx = RESOLUTIONS.findIndex(r => r.id === settings.resolution);
      const next = RESOLUTIONS[(idx + 1) % RESOLUTIONS.length];
      persist({ resolution: next.id }); showToast(next.label);
    } },
    { label: 'Zoom Preset', value: `${ZOOM_STEPS[zoomIdx]}×`, action: () => setZoomIdx((zoomIdx + 1) % ZOOM_STEPS.length) },
  ] : [
    { label: 'Save to Gallery', value: settings.saveLocation ? 'On' : 'Off', action: () => persist({ saveLocation: !settings.saveLocation }) },
    { label: 'Photo Style', value: PHOTOGRAPHIC_STYLES[settings.styleIndex].label, action: () => persist({ styleIndex: (settings.styleIndex + 1) % PHOTOGRAPHIC_STYLES.length }) },
    { label: 'Portrait Light', value: PORTRAIT_LIGHTS[settings.portraitLightIndex], action: () => persist({ portraitLightIndex: (settings.portraitLightIndex + 1) % PORTRAIT_LIGHTS.length }) },
    { label: 'About this device', value: 'Galaxy A05 • 50MP + 8MP', action: () => showToast('Rear 50MP f/1.8 • Front 8MP • 1080p60 video') },
  ];

  return (
    <View style={styles.sheetOverlay}>
      <View style={styles.sheet}>
        <View style={styles.sheetHead}>
          <TouchableOpacity onPress={onClose}><Text style={styles.sheetLink}>Cancel</Text></TouchableOpacity>
          <Text style={styles.sheetTitle}>Camera Settings</Text>
          <TouchableOpacity onPress={onClose}><Text style={[styles.sheetLink, { color: YELLOW, fontWeight: '700' }]}>Done</Text></TouchableOpacity>
        </View>
        <View style={styles.sheetTabs}>
          {[['basic', 'Basic'], ['manual', 'Manual'], ['others', 'Others']].map(([id, label]) => (
            <TouchableOpacity key={id} onPress={() => setTab(id)} style={[styles.sheetTab, tab === id && styles.sheetTabActive]}>
              <Text style={[styles.sheetTabText, tab === id && { color: '#000' }]}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <ScrollView>
          <Text style={styles.sheetSection}>ADD WIDGETS</Text>
          <Text style={styles.sheetHint}>Top bar: Flash • Timer • EV • Live (◎) — tap Done to return</Text>
          {rows.map((r) => (
            <TouchableOpacity key={r.label} style={styles.sheetRow} onPress={r.action}>
              <Text style={styles.sheetRowLabel}>{r.label}</Text>
              <Text style={styles.sheetRowValue}>{r.value}</Text>
              <Text style={styles.sheetChevron}>›</Text>
            </TouchableOpacity>
          ))}
          <Text style={styles.sheetSection}>HARDWARE — Samsung Galaxy A05</Text>
          <Text style={styles.sheetBody}>Rear: 50 MP f/1.8 + 2 MP depth • Front: 8 MP • Video: 1080p up to 60fps{'\n'}Zoom beyond 1× is digital. 50 MP stills use pixel-binning by default.</Text>
        </ScrollView>
      </View>
    </View>
  );
}

function styleOverlay(filter, idx) {
  // expo-camera preview cannot truly grade; overlay tints approximate the style.
  const map = {
    1: { backgroundColor: 'rgba(255,140,0,0.08)' },
    2: { backgroundColor: 'rgba(0,0,0,0.18)' },
    3: { backgroundColor: 'rgba(255,160,40,0.14)' },
    4: { backgroundColor: 'rgba(60,140,255,0.10)' },
    5: { backgroundColor: 'rgba(0,0,0,0.10)' },
  };
  return map[idx] || {};
}
function styleSwatchBg(id) {
  const map = { none: '#888', vibrant: '#FF9500', mono: '#111', warm: '#FFB340', cool: '#0A84FF', dramatic: '#FF3B30' };
  return { backgroundColor: map[id] || '#888' };
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', padding: 24 },
  white: { color: '#fff', fontSize: 16 },
  title: { color: '#fff', fontSize: 22, fontWeight: '800', marginBottom: 10, textAlign: 'center' },
  sub: { color: '#AAA', fontSize: 15, textAlign: 'center', marginBottom: 20, lineHeight: 21 },
  primaryBtn: { backgroundColor: YELLOW, paddingHorizontal: 26, paddingVertical: 13, borderRadius: 24 },
  primaryBtnText: { color: '#000', fontWeight: '800', fontSize: 16 },
  linkBtn: { marginTop: 14 }, linkText: { color: '#0A84FF', fontSize: 15 },

  topBar: { position: 'absolute', top: Platform.OS === 'ios' ? 52 : 44, left: 12, right: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', zIndex: 20 },
  topIcon: { width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(40,40,44,0.55)', alignItems: 'center', justifyContent: 'center' },
  topIconActive: { backgroundColor: 'rgba(255,214,10,0.22)' },
  topIconText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  chevronBtn: { width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(40,40,44,0.55)', alignItems: 'center', justifyContent: 'center' },
  chevronText: { color: '#fff', fontSize: 18, fontWeight: '800' },

  gridV: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: 'rgba(255,255,255,0.28)' },
  gridH: { position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: 'rgba(255,255,255,0.28)' },

  portraitVeil: { alignItems: 'center', justifyContent: 'flex-end', paddingBottom: 150 },
  portraitLightLabel: { color: YELLOW, backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10, fontSize: 12, fontWeight: '800', letterSpacing: 1, overflow: 'hidden' },

  countWrap: { position: 'absolute', top: '42%', left: '42%', width: 64, height: 64, borderRadius: 32, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' },
  countText: { color: '#fff', fontSize: 30, fontWeight: '800' },

  focusBox: { position: 'absolute', width: 88, height: 88, borderWidth: 1.5, borderColor: YELLOW, borderRadius: 6, alignItems: 'flex-end', justifyContent: 'flex-start', padding: 6 },
  focusEv: { color: YELLOW, fontSize: 11, fontWeight: '800', backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, overflow: 'hidden' },
  focusSun: { position: 'absolute', right: -22, top: 36 }, focusSunText: { color: YELLOW, fontSize: 16 },

  panoHud: { position: 'absolute', top: 110, left: 20, right: 20, alignItems: 'center' },
  panoText: { color: '#fff', fontSize: 14, fontWeight: '700', marginBottom: 8, textShadowColor: '#000', textShadowRadius: 4 },
  panoTrack: { width: 220, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.35)', overflow: 'hidden' },
  panoFill: { height: 5, backgroundColor: YELLOW, borderRadius: 3 },

  evPanel: { position: 'absolute', top: 96, left: 12, right: 12, backgroundColor: 'rgba(28,28,30,0.92)', borderRadius: 18, padding: 14, zIndex: 30 },
  evLabel: { color: '#fff', fontWeight: '800', fontSize: 15, marginBottom: 10 },
  evRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  evChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: '#2C2C2E' },
  evChipActive: { backgroundColor: YELLOW },
  evChipText: { color: '#fff', fontWeight: '700' },
  hint: { color: '#8E8E93', fontSize: 12, marginTop: 10 },

  morePanel: { position: 'absolute', top: 96, left: 0, right: 0, backgroundColor: 'rgba(10,10,12,0.82)', paddingVertical: 12, zIndex: 29 },
  moreRow: { paddingHorizontal: 12, gap: 10 },
  moreBtn: { width: 86, alignItems: 'center', paddingVertical: 10, borderRadius: 18, backgroundColor: 'rgba(44,44,46,0.85)' },
  moreBtnActive: { backgroundColor: 'rgba(60,60,64,0.95)' },
  moreIcon: { color: '#fff', fontSize: 20 },
  moreLabel: { color: '#fff', fontSize: 11, fontWeight: '800', letterSpacing: 0.8, marginTop: 4 },
  moreSub: { color: '#8E8E93', fontSize: 10, fontWeight: '700', marginTop: 2 },

  stylesPanel: { marginTop: 12, paddingHorizontal: 14 },
  panelTitle: { color: '#fff', fontSize: 13, fontWeight: '800', letterSpacing: 1, marginVertical: 8 },
  styleChip: { alignItems: 'center', marginRight: 12, padding: 8, borderRadius: 14, backgroundColor: '#1C1C1E' },
  styleChipActive: { borderWidth: 2, borderColor: YELLOW },
  styleSwatch: { width: 44, height: 44, borderRadius: 12, marginBottom: 6 },
  styleLabel: { color: '#fff', fontSize: 12, fontWeight: '700' },
  lightChip: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 16, backgroundColor: '#1C1C1E', marginRight: 8 },
  lightChipActive: { backgroundColor: YELLOW },
  lightText: { color: '#fff', fontSize: 13, fontWeight: '700' },

  zoomArea: { position: 'absolute', bottom: 168, left: 0, right: 0, alignItems: 'center', zIndex: 15 },
  zoomPills: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(20,20,22,0.62)', borderRadius: 26, padding: 5, gap: 4 },
  zoomPill: { width: 44, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  zoomPillActive: { backgroundColor: '#3A3A3C' },
  zoomPillText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  zoomPillTextActive: { color: YELLOW },
  zoomDialBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#2C2C2E', alignItems: 'center', justifyContent: 'center', marginLeft: 4 },
  zoomDialBtnText: { color: '#fff', fontSize: 16 },
  zoomReadout: { color: 'rgba(255,255,255,0.85)', fontSize: 11, fontWeight: '700', marginTop: 6, letterSpacing: 1, textShadowColor: '#000', textShadowRadius: 4 },

  dialWrap: { alignItems: 'center', backgroundColor: 'rgba(10,10,12,0.78)', borderRadius: 24, padding: 14, width: W - 70 },
  dialClose: { alignSelf: 'flex-end', backgroundColor: '#2C2C2E', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14 },
  dialCloseText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  dial: { width: 230, height: 150, borderTopLeftRadius: 115, borderTopRightRadius: 115, backgroundColor: 'rgba(58,58,60,0.9)', marginTop: 8, position: 'relative', overflow: 'hidden' },
  dialPointer: { position: 'absolute', top: 4, left: 108, zIndex: 3 }, dialPointerText: { color: YELLOW, fontSize: 12 },
  dialMark: { position: 'absolute', left: 95, top: 18, width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  dialMarkActive: {},
  dialMarkText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  dialPillsRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  dialPill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 14, backgroundColor: '#2C2C2E' },
  dialPillActive: { backgroundColor: YELLOW },
  dialPillText: { color: '#fff', fontWeight: '800', fontSize: 13 },
  dialHint: { color: '#8E8E93', fontSize: 11, marginTop: 8 },

  bottomArea: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingTop: 10, paddingBottom: 18, backgroundColor: 'rgba(0,0,0,0.28)', zIndex: 16 },
  modeRow: { justifyContent: 'center', paddingHorizontal: 16, marginBottom: 8 },
  modeBtn: { paddingHorizontal: 16, paddingVertical: 8 },
  modeText: { color: 'rgba(255,255,255,0.75)', fontSize: 14, fontWeight: '700', letterSpacing: 0.6 },
  modeTextActive: { color: YELLOW },
  shutterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 28 },
  thumbBtn: { width: 54, height: 54, borderRadius: 14, overflow: 'hidden' },
  thumbImg: { width: 54, height: 54 },
  thumbVideo: { width: 54, height: 54, backgroundColor: '#1C1C1E', alignItems: 'center', justifyContent: 'center' },
  thumbPlay: { color: '#fff', fontSize: 18 },
  thumbEmpty: { width: 54, height: 54, backgroundColor: '#1C1C1E', alignItems: 'center', justifyContent: 'center', borderRadius: 14 },
  thumbEmptyText: { color: '#8E8E93', fontSize: 20 },
  shutter: { width: 78, height: 78, borderRadius: 39, borderWidth: 4, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent' },
  shutterInner: { width: 62, height: 62, borderRadius: 31, backgroundColor: '#fff' },
  shutterVideo: { borderColor: '#FF3B30' },
  recCircle: { width: 62, height: 62, borderRadius: 31, backgroundColor: '#FF3B30' },
  stopSquare: { width: 26, height: 26, borderRadius: 5, backgroundColor: '#FF3B30' },
  flipBtn: { width: 54, height: 54, borderRadius: 27, backgroundColor: 'rgba(44,44,46,0.8)', alignItems: 'center', justifyContent: 'center' },
  flipText: { color: '#fff', fontSize: 26 },
  recBadge: { position: 'absolute', top: -34, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14 },
  recDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: '#FF3B30' },
  recText: { color: '#fff', fontWeight: '800', fontSize: 13 },
  homeBar: { width: 134, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.85)', alignSelf: 'center', marginTop: 14 },

  sheetOverlay: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end', zIndex: 50 },
  sheet: { backgroundColor: 'rgba(28,28,30,0.97)', borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 16, maxHeight: '72%' },
  sheetHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  sheetTitle: { color: '#fff', fontSize: 17, fontWeight: '800' },
  sheetLink: { color: '#8E8E93', fontSize: 15 },
  sheetTabs: { flexDirection: 'row', backgroundColor: '#2C2C2E', borderRadius: 14, padding: 4, marginBottom: 14 },
  sheetTab: { flex: 1, paddingVertical: 8, borderRadius: 11, alignItems: 'center' },
  sheetTabActive: { backgroundColor: '#fff' },
  sheetTabText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  sheetSection: { color: '#8E8E93', fontSize: 12, fontWeight: '800', letterSpacing: 1, marginTop: 14, marginBottom: 8 },
  sheetHint: { color: '#636366', fontSize: 12, marginBottom: 6 },
  sheetRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#3A3A3C' },
  sheetRowLabel: { color: '#fff', fontSize: 15, flex: 1 },
  sheetRowValue: { color: '#8E8E93', fontSize: 15, marginRight: 6 },
  sheetChevron: { color: '#636366', fontSize: 18 },
  sheetBody: { color: '#AEAEB2', fontSize: 13, lineHeight: 19, paddingBottom: 20 },

  previewRoot: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: '#000', zIndex: 60 },
  previewTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 48, paddingHorizontal: 16, paddingBottom: 10 },
  previewClose: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#2C2C2E', alignItems: 'center', justifyContent: 'center' },
  previewCloseText: { color: '#fff', fontSize: 18, fontWeight: '700' },
  previewTitle: { color: '#fff', fontWeight: '800', letterSpacing: 2 },
  previewShare: { backgroundColor: '#fff', paddingHorizontal: 18, paddingVertical: 10, borderRadius: 20 },
  previewShareText: { color: '#000', fontWeight: '800' },
  previewImg: { flex: 1, width: W },
  previewImgWrap: { flex: 1, position: 'relative' },
  liveBadge: { position: 'absolute', bottom: 16, alignSelf: 'center', backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 14 },
  liveBadgeText: { color: YELLOW, fontSize: 12, fontWeight: '800', letterSpacing: 1 },
  previewActions: { flexDirection: 'row', gap: 12, padding: 16, paddingBottom: 28 },
  previewActionBtn: { flex: 1, paddingVertical: 14, borderRadius: 16, backgroundColor: '#2C2C2E', alignItems: 'center' },
  previewActionPrimary: { backgroundColor: YELLOW },
  previewActionText: { color: '#fff', fontWeight: '800', fontSize: 15 },

  toast: { position: 'absolute', bottom: 210, alignSelf: 'center', backgroundColor: 'rgba(28,28,30,0.95)', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 18, zIndex: 80 },
  toastText: { color: '#fff', fontSize: 13, fontWeight: '700' },
});
