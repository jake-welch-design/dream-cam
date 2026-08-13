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

let video;
let uploadedImage = null;
let photoMode = false;
let flash = 0;

let sh = {};
let fb = {};

let cameraFacingMode = "environment";
let availableCameras = [];
let currentCameraIndex = 0;
let isMobile = false;

function setup() {
  isMobile = window.innerWidth <= 600;
  if (isMobile) {
    const canvasWidth = window.innerWidth;
    const canvasHeight = (canvasWidth / 600) * 800;
    createCanvas(canvasWidth, canvasHeight, WEBGL);
  } else {
    createCanvas(600, 800, WEBGL);
  }

  pixelDensity(min(displayDensity(), 2));
  noStroke();

  const container = document.querySelector("body");
  const canvases = document.querySelectorAll("canvas");
  const canvas = canvases[canvases.length - 1];

  if (isMobile) {
    canvas.style.margin = "auto";
    canvas.style.display = "block";
    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.justifyContent = "center";
    container.style.alignItems = "center";
    container.style.height = "100vh";
  } else {
    canvas.style.margin = "auto";
    canvas.style.display = "block";
    container.style.display = "flex";
    container.style.justifyContent = "center";
    container.style.alignItems = "center";
    container.style.height = "100vh";
    container.style.paddingTop = "100px";
    container.style.paddingBottom = "100px";
    container.style.boxSizing = "border-box";
  }

  buildPipeline();

  if (isMobile) {
    initializeCamerasWithEnumeration();
  } else {
    video = createCapture(VIDEO);
    video.hide();
  }

  const shutterButton = document.getElementById("shutter-button");
  shutterButton.addEventListener("click", captureImage);

  const flipButton = document.getElementById("flip-button");
  flipButton.addEventListener("click", flipCamera);

  if (!isMobile) {
    document.getElementById("upload-trigger").addEventListener("click", (e) => {
      e.preventDefault();
      document.getElementById("photo-upload").click();
    });
    document.getElementById("photo-upload").addEventListener("change", (e) => {
      processPhotoFile(e.target.files[0]);
      e.target.value = "";
    });
  }

  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    processPhotoFile(e.dataTransfer.files[0]);
  });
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
  if (photoMode) return !!uploadedImage;
  return !!(
    video &&
    video.elt &&
    video.elt.readyState === 4 &&
    video.width > 0
  );
}

function draw() {
  background(0);
  if (!sourceReady()) return;

  const src = photoMode ? uploadedImage : video;
  const R = LOOK.bloomRadius;

  pass(sh.source, fb.src, {
    uTex: src,
    uSrcAspect: src.width / src.height,
    uMirror: !photoMode && cameraFacingMode === "user" ? 1 : 0,
    uFlipY: SOURCE_FLIP_Y,
  });

  pass(sh.down, fb.half1, { uTex: fb.src.f, uSrcTexel: texel(fb.src) });
  pass(sh.blur, fb.half2, {
    uTex: fb.half1.f,
    uDir: [LOOK.softRadius / fb.half1.w, 0],
  });
  pass(sh.blur, fb.soft, {
    uTex: fb.half2.f,
    uDir: [0, LOOK.softRadius / fb.half2.h],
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
    uStep: 1.5 / fb.quarter1.w,
    uGain: 1.0,
  });
  pass(sh.streak, fb.streak, {
    uTex: fb.quarter2.f,
    uStep: 9.0 / fb.quarter2.w,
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
    uFlash: flash,
    uTime: frameCount % 1000,
  });

  if (flash > 0.001) {
    flash *= 0.55;
  } else {
    flash = 0;
  }
}

async function captureImage() {
  flash = 0.9;

  if (video && video.elt) {
    video.elt.pause();
  }

  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  const seconds = String(now.getSeconds()).padStart(2, "0");
  const filename = `${year}-${month}-${day}_dream${hours}${minutes}${seconds}.png`;

  if (isMobile && navigator.canShare) {
    try {
      const canvas = document.querySelector("canvas");
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      const file = new File([blob], filename, { type: "image/png" });

      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: "Dream Cam Photo",
        });
        if (video && video.elt) {
          video.elt.play();
        }
        return;
      }
    } catch (err) {
      if (err.name !== "AbortError") {
        console.log("Share failed, falling back to download:", err);
      }
    }
    if (video && video.elt) {
      video.elt.play();
    }
  }

  saveCanvas(filename.replace(".png", ""), "png");
  if (video && video.elt) {
    video.elt.play();
  }
}

async function initializeCamerasWithEnumeration() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    stream.getTracks().forEach((track) => track.stop());

    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoDevices = devices.filter(
      (device) => device.kind === "videoinput",
    );

    const findCamera = (keywords) => {
      return videoDevices.find((d) => {
        const label = d.label.toLowerCase();
        return keywords.some((k) => label.includes(k));
      });
    };

    const ultraWideCamera = findCamera(["ultra wide", "ultra-wide", "0.5x"]);
    const wideCamera =
      findCamera(["back camera"]) ||
      videoDevices.find((d) => {
        const label = d.label.toLowerCase();
        return (
          label.includes("wide") &&
          !label.includes("ultra") &&
          label.includes("back")
        );
      });
    const telephotoCamera = findCamera(["telephoto", "3x"]);

    const frontCamera = findCamera(["front", "facetime", "user"]);

    window.ultraWideCamera = ultraWideCamera;
    window.wideCamera = wideCamera;
    window.telephotoCamera = telephotoCamera;
    window.frontCamera = frontCamera;

    if (cameraFacingMode === "user") {
      availableCameras = frontCamera ? [frontCamera] : [];
    } else {
      availableCameras = [ultraWideCamera, wideCamera, telephotoCamera].filter(
        Boolean,
      );
    }

    if (availableCameras.length === 0) {
      availableCameras = videoDevices;
    }

    buildLensSelector();

    if (availableCameras.length > 0) {
      const wideIndex = availableCameras.findIndex(
        (c) => c.deviceId === window.wideCamera?.deviceId,
      );
      switchToCamera(wideIndex !== -1 ? wideIndex : 0);
    } else {
      video = createCapture({
        audio: false,
        video: { facingMode: cameraFacingMode },
      });
      video.hide();
    }
  } catch (err) {
    console.error("Error enumerating cameras:", err);
    video = createCapture({
      audio: false,
      video: { facingMode: cameraFacingMode },
    });
    video.hide();
  }
}

function buildLensSelector() {
  const container = document.getElementById("lens-selector");
  container.innerHTML = "";

  if (cameraFacingMode !== "environment") {
    container.style.display = "none";
    return;
  }

  const ultraWide = window.ultraWideCamera;
  const wide = window.wideCamera;
  const telephoto = window.telephotoCamera;

  const lensOptions = [
    { label: "0.5", camera: ultraWide },
    { label: "1", camera: wide },
    { label: "3", camera: telephoto },
  ];

  const availableLenses = lensOptions.filter((l) => l.camera);
  if (availableLenses.length <= 1) {
    container.style.display = "none";
    return;
  }

  container.style.display = "flex";

  lensOptions.forEach((lens) => {
    const btn = document.createElement("button");
    btn.className = "lens-btn";

    if (
      lens.camera &&
      availableCameras[currentCameraIndex] &&
      lens.camera.deviceId === availableCameras[currentCameraIndex].deviceId
    ) {
      btn.classList.add("active");
    }

    if (!lens.camera) {
      btn.classList.add("disabled");
    }

    btn.textContent = lens.label;

    if (lens.camera) {
      btn.addEventListener("click", () =>
        switchToCameraByDeviceId(lens.camera.deviceId),
      );
    }

    container.appendChild(btn);
  });
}

function switchToCameraByDeviceId(deviceId) {
  const index = availableCameras.findIndex((c) => c.deviceId === deviceId);
  if (index !== -1) {
    switchToCamera(index);
  }
}

function switchToCamera(index) {
  if (index < 0 || index >= availableCameras.length) return;

  currentCameraIndex = index;
  const camera = availableCameras[index];

  if (video && video.elt && video.elt.srcObject) {
    video.elt.srcObject.getTracks().forEach((track) => track.stop());
    video.remove();
  }

  video = createCapture({
    audio: false,
    video: {
      deviceId: { exact: camera.deviceId },
    },
  });
  video.hide();

  buildLensSelector();
}

function flipCamera() {
  if (cameraFacingMode === "user") {
    cameraFacingMode = "environment";
    availableCameras = [
      window.ultraWideCamera,
      window.wideCamera,
      window.telephotoCamera,
    ].filter(Boolean);
  } else {
    cameraFacingMode = "user";
    availableCameras = window.frontCamera ? [window.frontCamera] : [];
  }

  if (video && video.elt && video.elt.srcObject) {
    video.elt.srcObject.getTracks().forEach((track) => track.stop());
  }
  video.remove();

  buildLensSelector();

  if (availableCameras.length > 0) {
    if (cameraFacingMode === "environment") {
      const wideIndex = availableCameras.findIndex(
        (c) => c.deviceId === window.wideCamera?.deviceId,
      );
      currentCameraIndex = wideIndex !== -1 ? wideIndex : 0;
    } else {
      currentCameraIndex = 0;
    }
    switchToCamera(currentCameraIndex);
  } else {
    video = createCapture({
      audio: false,
      video: {
        facingMode: {
          exact: cameraFacingMode,
        },
      },
    });
    video.hide();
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
