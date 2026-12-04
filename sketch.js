const LOOK = {
  threshold: 0.56,
  knee: 0.3,
  softRadius: 2.4,
  bloomRadius: 1.6,
  glow: 1.0,
  diffuse: 0.42,
  streak: 0.5,
  grain: 0.03,
};

const SOURCE_FLIP_Y = 1;

let video = null;
let uploadedImage = null;
let photoMode = false;
let flash = 0;

let sh = {};
let fb = {};

let cameraFacingMode = "environment";
let detectedModel = "Unknown";
let physicalCameras = {
  ultraWide: null,
  wide: null,
  telephoto: null,
  front: null,
};
let lensOptions = [];
let activeLensId = "1";
let currentDeviceId = null;
let targetShaderZoom = 1.0;
let displayShaderZoom = 1.0;
let cameraSwitchToken = 0;
let isMobile = false;

function setup() {
  isMobile =
    window.innerWidth <= 600 ||
    /iPhone|Android|iPod/i.test(navigator.userAgent || "");

  if (window.innerWidth <= 600) {
    const canvasWidth = window.innerWidth;
    const canvasHeight = (canvasWidth / 600) * 800;
    createCanvas(canvasWidth, canvasHeight, WEBGL);
  } else {
    createCanvas(600, 800, WEBGL);
  }

  pixelDensity(min(displayDensity(), 3));
  noStroke();

  setupViewportCentering();

  buildPipeline();

  const hasModelOverride = new URLSearchParams(window.location.search).has(
    "model",
  );
  if (isMobile || hasModelOverride) {
    initializeCamerasWithEnumeration();
  } else {
    startDesktopCamera();
  }

  const shutterButton = document.getElementById("shutter-button");
  shutterButton.addEventListener("click", captureImage);

  const flipButton = document.getElementById("flip-button");
  flipButton.addEventListener("click", flipCamera);

  const uploadTrigger = document.getElementById("upload-trigger");
  if (uploadTrigger) {
    uploadTrigger.addEventListener("click", (e) => {
      e.preventDefault();
      document.getElementById("photo-upload").click();
    });
  }
  const photoUpload = document.getElementById("photo-upload");
  if (photoUpload) {
    photoUpload.addEventListener("change", (e) => {
      processPhotoFile(e.target.files[0]);
      e.target.value = "";
    });
  }

  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      processPhotoFile(e.dataTransfer.files[0]);
    }
  });
}

function syncViewportCenter() {
  const mainEl = document.querySelector("main");
  if (!mainEl) return;
  const vv = window.visualViewport;
  const vw = vv ? vv.width : window.innerWidth;
  const vh = vv ? vv.height : window.innerHeight;
  const offsetTop = vv ? vv.offsetTop : 0;
  const offsetLeft = vv ? vv.offsetLeft : 0;

  mainEl.style.position = "fixed";
  mainEl.style.top = `${offsetTop}px`;
  mainEl.style.left = `${offsetLeft}px`;
  mainEl.style.width = `${vw}px`;
  mainEl.style.height = `${vh}px`;
  mainEl.style.display = "flex";
  mainEl.style.justifyContent = "center";
  mainEl.style.alignItems = "center";
}

function setupViewportCentering() {
  const canvases = document.querySelectorAll("canvas");
  const canvas = canvases[canvases.length - 1];
  if (canvas) {
    canvas.style.display = "block";
    canvas.style.margin = "0";
  }
  syncViewportCenter();
  window.addEventListener("resize", syncViewportCenter);
  window.addEventListener("orientationchange", () => {
    setTimeout(syncViewportCenter, 100);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", syncViewportCenter);
    window.visualViewport.addEventListener("scroll", syncViewportCenter);
  }
}

function makeFB(w, h) {
  const f = createFramebuffer({
    width: w,
    height: h,
    density: 1,
    depth: false,
    antialias: false,
  });
  return { f, w, h };
}

function buildPipeline() {
  sh.source = createShader(VERT_QUAD, FRAG_SOURCE);
  sh.down = createShader(VERT_QUAD, FRAG_DOWN);
  sh.bright = createShader(VERT_QUAD, FRAG_BRIGHT);
  sh.blur = createShader(VERT_QUAD, FRAG_BLUR);
  sh.streak = createShader(VERT_QUAD, FRAG_STREAK);
  sh.composite = createShader(VERT_QUAD, FRAG_COMPOSITE);

  const pd = pixelDensity();
  const w = Math.max(4, Math.floor(width * pd));
  const h = Math.max(4, Math.floor(height * pd));
  const half = [Math.max(2, w >> 1), Math.max(2, h >> 1)];
  const quarter = [Math.max(2, w >> 2), Math.max(2, h >> 2)];
  const eighth = [Math.max(2, w >> 3), Math.max(2, h >> 3)];

  fb.src = makeFB(w, h);
  fb.half1 = makeFB(half[0], half[1]);
  fb.half2 = makeFB(half[0], half[1]);
  fb.soft = makeFB(half[0], half[1]);
  fb.quarter1 = makeFB(quarter[0], quarter[1]);
  fb.quarter2 = makeFB(quarter[0], quarter[1]);
  fb.streak = makeFB(quarter[0], quarter[1]);
  fb.eighth1 = makeFB(eighth[0], eighth[1]);
  fb.eighth2 = makeFB(eighth[0], eighth[1]);
}

function pass(shader_, target, uniforms) {
  const tw = target ? target.w : Math.floor(width * pixelDensity());
  const th = target ? target.h : Math.floor(height * pixelDensity());

  if (target) target.f.begin();
  shader(shader_);
  shader_.setUniform("uResolution", [tw, th]);
  for (const key in uniforms) {
    shader_.setUniform(key, uniforms[key]);
  }
  rect(0, 0, width, height);
  if (target) target.f.end();
}

function texel(buf) {
  return [1 / buf.w, 1 / buf.h];
}

function sourceReady() {
  if (photoMode) return !!(uploadedImage && uploadedImage.width > 0);
  return !!(
    video &&
    video.elt &&
    video.elt.readyState >= 2 &&
    video.elt.videoWidth > 0
  );
}

function renderPipeline(flashAmount) {
  const src = photoMode ? uploadedImage : video;
  const srcW = photoMode
    ? uploadedImage.width
    : video.elt.videoWidth || video.width;
  const srcH = photoMode
    ? uploadedImage.height
    : video.elt.videoHeight || video.height;

  displayShaderZoom += (targetShaderZoom - displayShaderZoom) * 0.38;
  if (Math.abs(targetShaderZoom - displayShaderZoom) < 0.004) {
    displayShaderZoom = targetShaderZoom;
  }
  const activeZoom = photoMode ? 1.0 : displayShaderZoom;

  // Normalize blur/streak step sizes so 3x Retina matches 2x look proportions
  const resScale = fb.src.h / 1350.0;
  const R = LOOK.bloomRadius * resScale;
  const softR = LOOK.softRadius * resScale;

  pass(sh.source, fb.src, {
    uTex: src,
    uSrcSize: [srcW, srcH],
    uMirror: !photoMode && cameraFacingMode === "user" ? 1 : 0,
    uFlipY: SOURCE_FLIP_Y,
    uZoom: activeZoom,
  });

  pass(sh.down, fb.half1, { uTex: fb.src.f, uSrcTexel: texel(fb.src) });
  pass(sh.blur, fb.half2, {
    uTex: fb.half1.f,
    uDir: [softR / fb.half1.w, 0],
  });
  pass(sh.blur, fb.soft, {
    uTex: fb.half2.f,
    uDir: [0, softR / fb.half2.h],
  });

  pass(sh.bright, fb.half1, {
    uTex: fb.src.f,
    uSrcTexel: texel(fb.src),
    uThreshold: LOOK.threshold,
    uKnee: LOOK.knee,
  });
  pass(sh.blur, fb.half2, { uTex: fb.half1.f, uDir: [R / fb.half1.w, 0] });
  pass(sh.blur, fb.half1, { uTex: fb.half2.f, uDir: [0, R / fb.half2.h] });

  pass(sh.down, fb.quarter1, {
    uTex: fb.half1.f,
    uSrcTexel: texel(fb.half1),
  });
  pass(sh.blur, fb.quarter2, {
    uTex: fb.quarter1.f,
    uDir: [R / fb.quarter1.w, 0],
  });
  pass(sh.blur, fb.quarter1, {
    uTex: fb.quarter2.f,
    uDir: [0, R / fb.quarter2.h],
  });

  pass(sh.down, fb.eighth1, {
    uTex: fb.quarter1.f,
    uSrcTexel: texel(fb.quarter1),
  });
  pass(sh.blur, fb.eighth2, {
    uTex: fb.eighth1.f,
    uDir: [R / fb.eighth1.w, 0],
  });
  pass(sh.blur, fb.eighth1, {
    uTex: fb.eighth2.f,
    uDir: [0, R / fb.eighth2.h],
  });

  pass(sh.streak, fb.quarter2, {
    uTex: fb.quarter1.f,
    uStep: (1.5 * resScale) / fb.quarter1.w,
    uGain: 1.0,
  });
  pass(sh.streak, fb.streak, {
    uTex: fb.quarter2.f,
    uStep: (9.0 * resScale) / fb.quarter2.w,
    uGain: 3.0,
  });

  pass(sh.composite, null, {
    uSrc: fb.src.f,
    uSoft: fb.soft.f,
    uBloomNear: fb.half1.f,
    uBloomMid: fb.quarter1.f,
    uBloomWide: fb.eighth1.f,
    uStreak: fb.streak.f,
    uGlow: LOOK.glow,
    uDiffuse: LOOK.diffuse,
    uStreakAmount: LOOK.streak,
    uGrain: LOOK.grain,
    uFlash: flashAmount,
    uTime: frameCount % 1000,
  });
}

function draw() {
  background(0);
  if (!sourceReady()) return;

  renderPipeline(flash);

  if (flash > 0.001) {
    flash *= 0.55;
  } else {
    flash = 0;
  }
}

async function captureImage() {
  if (!sourceReady()) return;

  if (video && video.elt && !photoMode) {
    video.elt.pause();
  }

  renderPipeline(0.0);

  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  const seconds = String(now.getSeconds()).padStart(2, "0");
  const filename = `${year}-${month}-${day}_dream${hours}${minutes}${seconds}.png`;

  flash = 0.9;

  if (isMobile && navigator.canShare) {
    try {
      const canvas = document.querySelector("canvas");
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (blob) {
        const file = new File([blob], filename, { type: "image/png" });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: "Dream Cam Photo",
          });
          if (video && video.elt && !photoMode) {
            video.elt.play();
          }
          return;
        }
      }
    } catch (err) {
      if (err.name !== "AbortError") {
        console.log("Share failed, falling back to download:", err);
      } else {
        if (video && video.elt && !photoMode) {
          video.elt.play();
        }
        return;
      }
    }
  }

  saveCanvas(filename.replace(".png", ""), "png");
  if (video && video.elt && !photoMode) {
    video.elt.play();
  }
}

function startDesktopCamera() {
  stopCurrentVideo();
  video = createCapture({
    audio: false,
    video: {
      width: { ideal: 2560 },
      height: { ideal: 1920 },
    },
  });
  video.hide();
}

function stopCurrentVideo() {
  if (!video) return;
  try {
    if (video.elt && video.elt.srcObject) {
      video.elt.srcObject.getTracks().forEach((track) => track.stop());
      video.elt.srcObject = null;
    }
    if (
      typeof _renderer !== "undefined" &&
      _renderer &&
      _renderer.textures &&
      video.elt
    ) {
      const tex = _renderer.textures.get(video.elt);
      if (tex && typeof tex.remove === "function") tex.remove();
      _renderer.textures.delete(video.elt);
    }
    video.remove();
  } catch (e) {
    console.warn("Cleanup warning:", e);
  }
  video = null;
}

function classifyCameras(videoDevices) {
  const getCaps = (d) =>
    typeof d.getCapabilities === "function" ? d.getCapabilities() : null;

  const isFront = (d) => {
    const label = (d.label || "").toLowerCase();
    const caps = getCaps(d);
    const facing = caps && Array.isArray(caps.facingMode) ? caps.facingMode : [];
    if (facing.includes("user")) return true;
    return /\b(front|facetime|truedepth|center stage|selfie|user)\b/.test(label);
  };

  const isVirtualMulti = (d) => {
    const label = (d.label || "").toLowerCase();
    return /\b(dual|triple|virtual|desk view|continuity)\b/.test(label);
  };

  const frontCandidates = videoDevices.filter(isFront);
  const front =
    frontCandidates.find((d) => !/desk view/i.test(d.label || "")) ||
    frontCandidates[0] ||
    null;

  let rearPool = videoDevices.filter((d) => !isFront(d) && !isVirtualMulti(d));
  if (rearPool.length === 0) {
    rearPool = videoDevices.filter((d) => !isFront(d));
  }

  const ultraWide =
    rearPool.find((d) =>
      /ultra[\s-]?wide|0\.5x|13\s?mm/i.test(d.label || ""),
    ) || null;

  const telephoto =
    rearPool.find((d) =>
      /telephoto|\btele\b|tetraprism|periscope|\b([3458])x\b|(77|100|120|200)\s?mm/i.test(
        d.label || "",
      ),
    ) || null;

  const wide =
    rearPool.find(
      (d) =>
        d !== ultraWide &&
        d !== telephoto &&
        /^(back camera|back wide camera|back fusion camera|rear camera)$/i.test(
          (d.label || "").trim(),
        ),
    ) ||
    rearPool.find(
      (d) =>
        d !== ultraWide &&
        d !== telephoto &&
        /\b(back|rear|wide|main|fusion|environment)\b/i.test(d.label || ""),
    ) ||
    rearPool.find((d) => d !== ultraWide && d !== telephoto) ||
    videoDevices.find((d) => !isFront(d)) ||
    null;

  return { ultraWide, wide, telephoto, front };
}

function detectPhoneProfile(cams) {
  const params = new URLSearchParams(window.location.search);
  const override = (params.get("model") || "").toLowerCase();

  const sw = Math.round(Math.min(window.screen.width, window.screen.height));
  const sh = Math.round(Math.max(window.screen.width, window.screen.height));
  const ua = navigator.userAgent || "";
  const isIPhone =
    /iPhone/i.test(ua) ||
    (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1 && sw <= 460);

  const { ultraWide, wide, telephoto } = cams;

  if (override.includes("18pro") || override.includes("17pro")) {
    const fallbackCam = wide || ultraWide || telephoto;
    return {
      model: "iPhone 18 Pro",
      lenses: [
        { id: "0.5", label: "0.5", camera: ultraWide || fallbackCam, zoom: 1.0 },
        { id: "1", label: "1", camera: wide || fallbackCam, zoom: 1.0 },
        { id: "2", label: "2", camera: wide || fallbackCam, zoom: 2.0 },
        { id: "4", label: "4", camera: telephoto || fallbackCam, zoom: 1.0 },
        { id: "8", label: "8", camera: telephoto || fallbackCam, zoom: 2.0 },
      ],
    };
  }
  if (override.includes("16pro") || override.includes("15promax")) {
    const fallbackCam = wide || ultraWide || telephoto;
    return {
      model: "iPhone 16 Pro",
      lenses: [
        { id: "0.5", label: "0.5", camera: ultraWide || fallbackCam, zoom: 1.0 },
        { id: "1", label: "1", camera: wide || fallbackCam, zoom: 1.0 },
        { id: "2", label: "2", camera: wide || fallbackCam, zoom: 2.0 },
        { id: "5", label: "5", camera: telephoto || fallbackCam, zoom: 1.0 },
      ],
    };
  }
  if (override.includes("15pro") || override.includes("14pro")) {
    const fallbackCam = wide || ultraWide || telephoto;
    return {
      model: "iPhone 15 Pro",
      lenses: [
        { id: "0.5", label: "0.5", camera: ultraWide || fallbackCam, zoom: 1.0 },
        { id: "1", label: "1", camera: wide || fallbackCam, zoom: 1.0 },
        { id: "2", label: "2", camera: wide || fallbackCam, zoom: 2.0 },
        { id: "3", label: "3", camera: telephoto || fallbackCam, zoom: 1.0 },
      ],
    };
  }

  if (telephoto) {
    const teleLabel = (telephoto.label || "").toLowerCase();

    if (/\b5x\b|120\s?mm/.test(teleLabel)) {
      return {
        model: "iPhone 16 Pro / 15 Pro Max",
        lenses: [
          { id: "0.5", label: "0.5", camera: ultraWide, zoom: 1.0 },
          { id: "1", label: "1", camera: wide, zoom: 1.0 },
          { id: "2", label: "2", camera: wide, zoom: 2.0 },
          { id: "5", label: "5", camera: telephoto, zoom: 1.0 },
        ],
      };
    }

    if (/\b3x\b|77\s?mm/.test(teleLabel)) {
      return {
        model: "iPhone 15 Pro / 14 Pro",
        lenses: [
          { id: "0.5", label: "0.5", camera: ultraWide, zoom: 1.0 },
          { id: "1", label: "1", camera: wide, zoom: 1.0 },
          { id: "2", label: "2", camera: wide, zoom: 2.0 },
          { id: "3", label: "3", camera: telephoto, zoom: 1.0 },
        ],
      };
    }

    if (
      (sw === 402 && sh === 874) ||
      (sw === 440 && sh === 956) ||
      /\b4x\b|100\s?mm/.test(teleLabel)
    ) {
      const isMax = sw === 440 && sh === 956;
      return {
        model: isMax ? "iPhone 18 Pro Max" : "iPhone 18 Pro",
        lenses: [
          { id: "0.5", label: "0.5", camera: ultraWide, zoom: 1.0 },
          { id: "1", label: "1", camera: wide, zoom: 1.0 },
          { id: "2", label: "2", camera: wide, zoom: 2.0 },
          { id: "4", label: "4", camera: telephoto, zoom: 1.0 },
          { id: "8", label: "8", camera: telephoto, zoom: 2.0 },
        ],
      };
    }

    if (sw === 430 && sh === 932) {
      return {
        model: "iPhone 15 Pro Max",
        lenses: [
          { id: "0.5", label: "0.5", camera: ultraWide, zoom: 1.0 },
          { id: "1", label: "1", camera: wide, zoom: 1.0 },
          { id: "2", label: "2", camera: wide, zoom: 2.0 },
          { id: "5", label: "5", camera: telephoto, zoom: 1.0 },
        ],
      };
    }

    if (sw === 393 && sh === 852) {
      return {
        model: "iPhone 15 Pro",
        lenses: [
          { id: "0.5", label: "0.5", camera: ultraWide, zoom: 1.0 },
          { id: "1", label: "1", camera: wide, zoom: 1.0 },
          { id: "2", label: "2", camera: wide, zoom: 2.0 },
          { id: "3", label: "3", camera: telephoto, zoom: 1.0 },
        ],
      };
    }

    if ((sw === 390 && sh === 844) || (sw === 428 && sh === 926)) {
      return {
        model: "iPhone 13 Pro",
        lenses: [
          { id: "0.5", label: "0.5", camera: ultraWide, zoom: 1.0 },
          { id: "1", label: "1", camera: wide, zoom: 1.0 },
          { id: "3", label: "3", camera: telephoto, zoom: 1.0 },
        ],
      };
    }

    return {
      model: isIPhone ? "iPhone 18 Pro" : "Pro Multi-Camera",
      lenses: isIPhone
        ? [
            { id: "0.5", label: "0.5", camera: ultraWide, zoom: 1.0 },
            { id: "1", label: "1", camera: wide, zoom: 1.0 },
            { id: "2", label: "2", camera: wide, zoom: 2.0 },
            { id: "4", label: "4", camera: telephoto, zoom: 1.0 },
            { id: "8", label: "8", camera: telephoto, zoom: 2.0 },
          ]
        : [
            { id: "0.5", label: "0.5", camera: ultraWide, zoom: 1.0 },
            { id: "1", label: "1", camera: wide, zoom: 1.0 },
            { id: "2", label: "2", camera: wide, zoom: 2.0 },
            { id: "4", label: "4", camera: telephoto, zoom: 1.0 },
          ],
    };
  }

  if (ultraWide && wide) {
    return {
      model: isIPhone ? "iPhone (Dual Fusion)" : "Dual Camera",
      lenses: [
        { id: "0.5", label: "0.5", camera: ultraWide, zoom: 1.0 },
        { id: "1", label: "1", camera: wide, zoom: 1.0 },
        { id: "2", label: "2", camera: wide, zoom: 2.0 },
      ],
    };
  }

  if (wide) {
    return {
      model: "Single Camera",
      lenses: [
        { id: "1", label: "1", camera: wide, zoom: 1.0 },
        { id: "2", label: "2", camera: wide, zoom: 2.0 },
      ],
    };
  }

  return { model: "Generic", lenses: [] };
}

async function initializeCamerasWithEnumeration() {
  try {
    const probeStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: "environment" },
    });
    probeStream.getTracks().forEach((track) => track.stop());

    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoDevices = devices.filter((d) => d.kind === "videoinput");

    physicalCameras = classifyCameras(videoDevices);
    const profile = detectPhoneProfile(physicalCameras);
    detectedModel = profile.model;
    lensOptions = profile.lenses;

    console.log(`[Dream Cam] Detected ${detectedModel}`, {
      lenses: lensOptions.map((l) => l.label),
      cameras: videoDevices.map((d) => d.label),
    });

    buildLensSelector();

    const defaultLens =
      lensOptions.find((l) => l.id === "1" && l.camera) ||
      lensOptions.find((l) => l.camera);

    if (defaultLens) {
      await selectLens(defaultLens.id);
    } else {
      await openCameraStream(null, cameraFacingMode);
    }
  } catch (err) {
    console.error("Error enumerating cameras:", err);
    await openCameraStream(null, cameraFacingMode);
  }
}

async function applyTrackOrShaderZoom(desiredZoom) {
  if (video && video.elt && video.elt.srcObject) {
    const track = video.elt.srcObject.getVideoTracks()[0];
    if (track && typeof track.getCapabilities === "function") {
      try {
        const caps = track.getCapabilities();
        if (
          caps &&
          caps.zoom &&
          typeof caps.zoom.max === "number" &&
          caps.zoom.max >= desiredZoom
        ) {
          const clampedZoom = Math.max(
            caps.zoom.min || 1,
            Math.min(desiredZoom, caps.zoom.max),
          );
          await track.applyConstraints({ advanced: [{ zoom: clampedZoom }] });
          targetShaderZoom = 1.0;
          displayShaderZoom = 1.0;
          return;
        }
      } catch (e) {
        // Fallback to high-res bicubic shader sensor crop on iOS WebKit
      }
    }
  }
  targetShaderZoom = desiredZoom;
}

async function openCameraStream(deviceId, fallbackFacing) {
  const token = ++cameraSwitchToken;
  stopCurrentVideo();

  const baseRes = {
    width: { ideal: 2560 },
    height: { ideal: 1920 },
  };

  let stream = null;
  if (deviceId) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          deviceId: { exact: deviceId },
          ...baseRes,
        },
      });
    } catch (err) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { deviceId: { exact: deviceId } },
        });
      } catch (err2) {
        console.warn("Exact deviceId failed, falling back to facingMode:", err2);
      }
    }
  }

  if (!stream) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: fallbackFacing || "environment",
          ...baseRes,
        },
      });
    } catch (err) {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: true,
      });
    }
  }

  if (token !== cameraSwitchToken) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }

  currentDeviceId = deviceId;

  const domVid = document.createElement("video");
  domVid.setAttribute("playsinline", "");
  domVid.setAttribute("webkit-playsinline", "");
  domVid.muted = true;
  domVid.autoplay = true;
  domVid.style.display = "none";
  document.body.appendChild(domVid);

  const vid = new p5.MediaElement(domVid, window);
  vid.loadedmetadata = false;

  domVid.addEventListener("loadedmetadata", () => {
    vid.width = domVid.width = domVid.videoWidth;
    vid.height = domVid.height = domVid.videoHeight;
    vid.loadedmetadata = true;
    domVid.play().catch(() => {});
  });

  domVid.srcObject = stream;
  domVid.play().catch(() => {});
  video = vid;
}

async function selectLens(lensId) {
  const lens = lensOptions.find((l) => l.id === lensId);
  if (!lens || !lens.camera) return;

  if (photoMode) {
    photoMode = false;
    uploadedImage = null;
  }

  activeLensId = lens.id;
  buildLensSelector();

  const samePhysicalSensor =
    video &&
    video.elt &&
    video.elt.srcObject &&
    currentDeviceId === lens.camera.deviceId;

  if (samePhysicalSensor) {
    await applyTrackOrShaderZoom(lens.zoom);
  } else {
    targetShaderZoom = lens.zoom;
    displayShaderZoom = lens.zoom;
    await openCameraStream(lens.camera.deviceId, "environment");
    if (lens.zoom > 1.0) {
      await applyTrackOrShaderZoom(lens.zoom);
    }
  }
}

function buildLensSelector() {
  const container = document.getElementById("lens-selector");
  if (!container) return;
  container.innerHTML = "";

  if (cameraFacingMode !== "environment") {
    container.style.display = "none";
    return;
  }

  const availableLenses = lensOptions.filter((l) => l.camera);
  if (availableLenses.length <= 1) {
    container.style.display = "none";
    return;
  }

  container.style.display = "flex";

  lensOptions.forEach((lens) => {
    const btn = document.createElement("button");
    btn.className = "lens-btn";

    if (lens.id === activeLensId && lens.camera) {
      btn.classList.add("active");
    }

    if (!lens.camera) {
      btn.classList.add("disabled");
    }

    btn.textContent =
      lens.id === activeLensId && lens.camera ? `${lens.label}×` : lens.label;

    if (lens.camera) {
      btn.addEventListener("click", () => {
        selectLens(lens.id);
      });
    }

    container.appendChild(btn);
  });
}

async function flipCamera() {
  if (photoMode) {
    photoMode = false;
    uploadedImage = null;
  }

  if (cameraFacingMode === "user") {
    cameraFacingMode = "environment";
    buildLensSelector();

    const restoreLens =
      lensOptions.find((l) => l.id === activeLensId && l.camera) ||
      lensOptions.find((l) => l.id === "1" && l.camera) ||
      lensOptions.find((l) => l.camera);

    if (restoreLens) {
      currentDeviceId = null;
      await selectLens(restoreLens.id);
    } else {
      targetShaderZoom = 1.0;
      displayShaderZoom = 1.0;
      await openCameraStream(null, "environment");
    }
  } else {
    cameraFacingMode = "user";
    currentDeviceId = null;
    targetShaderZoom = 1.0;
    displayShaderZoom = 1.0;
    buildLensSelector();

    const frontId = physicalCameras.front
      ? physicalCameras.front.deviceId
      : null;
    await openCameraStream(frontId, "user");
  }
}

function processPhotoFile(file) {
  if (!file || !file.type.startsWith("image/")) return;
  const url = URL.createObjectURL(file);
  loadImage(url, (img) => {
    uploadedImage = img;
    photoMode = true;
    if (video && video.elt) video.elt.pause();
    URL.revokeObjectURL(url);
  });
}

function backToLive() {
  if (!photoMode) return;
  photoMode = false;
  uploadedImage = null;
  if (video && video.elt) video.elt.play();
}

function keyPressed() {
  if (key.toLowerCase() === "s") {
    captureImage();
  } else if (keyCode === ESCAPE) {
    backToLive();
  } else if (keyCode === UP_ARROW) {
    LOOK.glow = min(LOOK.glow + 0.1, 3);
  } else if (keyCode === DOWN_ARROW) {
    LOOK.glow = max(LOOK.glow - 0.1, 0);
  } else if (keyCode === RIGHT_ARROW) {
    LOOK.diffuse = min(LOOK.diffuse + 0.05, 1);
  } else if (keyCode === LEFT_ARROW) {
    LOOK.diffuse = max(LOOK.diffuse - 0.05, 0);
  }
}
