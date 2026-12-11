# iPhone Camera (Samsung A05-এর জন্য)

iPhone Camera-এর মতো UI-তে তৈরি Android camera app — Samsung Galaxy A05-এ চালানোর জন্য।

## Hardware অনুযায়ী যা যা আছে

**Samsung Galaxy A05 (SM-A055F)**
- Rear: 50 MP f/1.8 main + 2 MP depth — Portrait mode-এ depth ব্যবহার
- Front: 8 MP f/2.0–2.2 selfie camera
- Video: 1080p up to 60fps (region অনুযায়ী)
- 0.5× ultra-wide A05-এ নেই — তাই front camera-তে 0.5× লুকানো, zoom 1× এর উপরে digital

## Features (reference ছবি অনুযায়ী)

- **Main interface:** full-screen viewfinder, grid (rule of thirds), gallery thumbnail, বড় white shutter, front/back flip
- **Camera modes:** SLO-MO • VIDEO • PHOTO • PORTRAIT • PANO (scrollable mode bar)
- **Zoom control:** iPhone 16-style dial (◔ বাটন) + 0.5× / 1× / 2× / 3× / 5× / 10× pills, swipe/pinch zoom
- **Focus & exposure:** viewfinder-এ tap → yellow focus box + EV, top EV (±) control, exposure slider panel
- **Top controls (iOS 18 style):** Flash (off/on/auto) • Timer (0/3/10s) • EV • chevron (⌄/⌃) • Live Photo (◎)
- **More panel (chevron খুললে):** FLASH • LIVE • TIMER • NIGHT • STYLES • EXPOSURE • LIGHT (portrait-এ) • SETTINGS
- **Photographic Styles:** Original • Vibrant • Mono • Warm • Cool • Dramatic
- **Portrait Lighting:** Natural • Studio • Contour • Stage • Stage Mono • High-Key
- **Live Photo:** PHOTO mode-এ ON থাকলে still + ~2s clip; preview-তে tap করলে clip play হয় (Android-এ iPhone-এর মতো Motion Photo approximation)
- **Settings:** ADD WIDGETS header সহ Basic / Manual / Others tabs — resolution (1080p/720p/4K*), grid, HDR, mirror front, sound, save location. সব setting phone-এ save থাকে।
- **Video:** red record button, elapsed timer, gallery-তে save
- **PANO:** guided capture + progress bar (*native panorama stitching A05/expo-camera-তে নেই — প্রথম frame save হয়, UI guide দেয়)

## A05-এ চালানো (সবচেয়ে সহজ উপায় — Expo Go)

1. Phone-এ **Expo Go** app install করুন (Play Store)
2. PC-তে Node.js 20+ থাকতে হবে (`node -v` দিয়ে দেখুন)
3. এই folder-এ:
   ```powershell
   npm install
   npx expo start
   ```
4. Terminal-এ আসা **QR code** Expo Go দিয়ে scan করুন — app phone-এ খুলবে
5. প্রথমবার camera + gallery permission Allow দিন

## নিজের APK বানানো (Expo Application Services)

```powershell
npm install -g eas-cli
eas login
eas build -p android --profile preview
```

## GitHub-এ push করা

```powershell
git init
git add .
git commit -m "iPhone-style camera app for Samsung A05"
gh repo create iphone-camera-a05 --public --source=. --push
```
(`gh` না থাকলে github.com-এ নতুন repo বানিয়ে remote add করে push করুন।)

## Project structure

```
App.js          — পুরো camera UI + logic (single file, strong & simple)
app.json        — app name, package com.local.iphonecamera.a05, permissions
index.js        — entry
assets/icon.png
```
