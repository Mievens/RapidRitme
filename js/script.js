let loop = null;
let river = null;

// ==================== CONSTANTEN ====================

const MIRROR = true;
const COLORS = {
    LEFT: [125, 211, 252],
    RIGHT: [252, 165, 165],
    PADDLE: [196, 181, 253],
};

const STATE_LOADING = "loading";
const STATE_RUNNING = "running";
const ALL_STATES = [STATE_LOADING, STATE_RUNNING];

// Slag detectie constanten
const STROKE_ZONES = {
    TOP_CENTER: { yMax: 0.5, xMin: 0.2, xMax: 0.8 },
    BOTTOM_SIDE: { yMin: 0.5, xEdge: 0.5 }
};

// Lean detectie constanten
const KEYPOINT_CONFIDENCE_THRESHOLD = 0.3;
const DEADZONE_DEG = 6; // Verhoogd van 4 naar 6
const MAX_LEAN_DEG = 35; // Verhoogd van 25 naar 35
const MAX_DISPLAY_LEAN_DEG = 35;
const ANGLE_HISTORY_SIZE = 20;
const BASELINE_FRAMES = 30;
const TURBULENCE_THRESHOLD = 0.45; // Verhoogd van 0.3 naar 0.45
const FALL_THRESHOLD = 0.75; // Verhoogd van 0.6 naar 0.75
const WARNING_THRESHOLD = 0.6; // Nieuwe threshold voor waarschuwing
const STORYBOARD_DELAY = 2000; // ms: toon storyboard na 2s calm river

const TORSO_KEYPOINT_NAMES = ["nose", "left_ear", "right_ear"];

// ==================== GLOBALE STATE ====================

let video, ctx;
let handPose, bodyPose;
let hands = [];
let poses = [];
let state = STATE_LOADING;
let $canvas, $state, $count, $result, $braceState, $instructionText, $storyboard;
let storyboardTimer = null;

// Slag tracking
let strokeCount = 0;
let isInTopCenter = false;
let lastPaddlePos = null;
let inactivityTimeout = null;
const INACTIVITY_DURATION = 15000;

// Lean tracking
let angleHistory = [];
let baselineAngle = null;
let frameCount = 0;
let lastFPSTime = performance.now();

// River state tracking
let currentRiverState = "calm"; // "calm" of "wild"
let isWildRiverLocked = false; // Als true, kan alleen via ML5 actie terug naar calm
let gameCompleted = false; // Als true, game is afgelopen na succesvolle brace
const CALM_DURATION = 4;
const WILD_DURATION = 1.5;
let raftWobble = null;

// Brace detector states
const BRACE_IDLE = "idle";
const BRACE_PUSH_DOWN = "push-down";
const BRACE_PULL_IN = "pull-in";
const BRACE_SUCCESS = "brace success";

let braceState = BRACE_IDLE;
let lastStateChange = performance.now();

// ==================== RIVIER ANIMATIE ====================

const riverOnRepeat = () => {
    if (!river) return;

    // Verplaats de eerste SVG naar het einde
    const first = river.firstElementChild;
    river.appendChild(first);

    // Zet de verplaatste SVG 300vh verder (na de andere twee)
    gsap.set(first, { y: "300vh" });
};

const riverLoop = () => {
    river = document.querySelector(".river");
    if (!river) {
        console.warn("Geen .river element gevonden");
        return;
    }

    const images = river.querySelectorAll(".game-layer-river");

    // Initiële positionering: zet alle drie de SVG's onder elkaar
    images.forEach((img, index) => {
        gsap.set(img, { y: index * 100 + "vh" });
    });

    loop = gsap.to(images, {
        y: "-=100vh",
        duration: 2,
        ease: "none",
        repeat: -1,
        onRepeat: riverOnRepeat,
        paused: true
    });
};

const startRiver = () => {
    if (!loop || !loop.paused()) return;
    loop.play();
};

const pauseRiver = () => {
    if (!loop || loop.paused()) return;
    loop.pause();
};

const resetInactivityTimer = () => {
    if (inactivityTimeout) {
        clearTimeout(inactivityTimeout);
    }

    if (strokeCount >= 2) {
        startRiver();
    }

    inactivityTimeout = setTimeout(() => {
        pauseRiver();
    }, INACTIVITY_DURATION);
};

const switchToWildRiver = () => {
    if (currentRiverState === "wild") return;
    if (gameCompleted) return; // Geen wild water meer na succesvolle brace
    currentRiverState = "wild";
    isWildRiverLocked = true; // Lock wild river state

    const images = river.querySelectorAll(".game-layer-river");
    images[0].src = "img/wild_desktop.svg";
    images[1].src = "img/wild_dekstop2.svg";
    images[2].src = "img/wild_dekstop3.svg";

    if (loop) {
        loop.duration(WILD_DURATION);
    }

    // Start raft wiebel animatie
    const raft = document.querySelector(".game-layer-raft");
    if (raft && !raftWobble) {
        raftWobble = gsap.to(raft, {
            rotation: "+=20",
            x: "+=30",
            y: "+=20",
            duration: 0.8,
            ease: "rough({ template: none.out, strength: 3, points: 50, taper: none, randomize: true, clamp: false })",
            repeat: -1,
            yoyo: true
        });
    }
};

const switchToCalmRiver = () => {
    if (currentRiverState === "calm") return;
    // Blokkeer als wild river locked is
    if (isWildRiverLocked) return;
    currentRiverState = "calm";

    const images = river.querySelectorAll(".game-layer-river");
    images[0].src = "img/rustig_desktop.svg";
    images[1].src = "img/rustig_dekstop2.svg";
    images[2].src = "img/rustig_dekstop3.svg";

    if (loop) {
        loop.duration(CALM_DURATION);
    }

    // Stop raft wiebel en reset positie
    if (raftWobble) {
        raftWobble.kill();
        raftWobble = null;

        const raft = document.querySelector(".game-layer-raft");
        if (raft) {
            gsap.to(raft, {
                rotation: 0,
                x: 0,
                y: 0,
                duration: 0.5,
                ease: "power2.out"
            });
        }
    }
};

const updateRiverState = (raftState) => {
    if (raftState === "turbulent" || raftState === "fall") {
        switchToWildRiver();
    } else {
        switchToCalmRiver();
    }
};

// Roep deze functie aan vanuit je ML5 handeling om wild river te ontgrendelen
const unlockWildRiver = () => {
    if (isWildRiverLocked) {
        isWildRiverLocked = false;
        gameCompleted = true; // Game is afgelopen
        switchToCalmRiver();
        console.log("Wild river unlocked! Game completed!");

        // Laat de rustige rivier nog 2s lopen en toon daarna storyboard
        const completionModal = document.querySelector('#completion-modal');
        if (completionModal) {
            completionModal.classList.add('hidden');
            completionModal.classList.remove('show');
        }

        if (storyboardTimer) clearTimeout(storyboardTimer);
        storyboardTimer = setTimeout(() => {
            if ($storyboard) {
                $storyboard.classList.remove('hidden');
                $storyboard.classList.add('show');
            }
            pauseRiver();
        }, STORYBOARD_DELAY);
    }
};

const onMl5ActionDetected = (strength = 0) => {
    if (!loop) return;
    const speed = gsap.utils.mapRange(0, 1, 3, 0.5, strength);
    loop.timeScale(speed);
};

// ==================== STATE & SETUP ====================

const setState = (value) => {
    state = value;
    $state.textContent = state;
    document.documentElement.classList.remove(...ALL_STATES);
    document.documentElement.classList.add(state);
};

const preload = async () => {
    setState(STATE_LOADING);
    requestAnimationFrame(draw);

    handPose = await ml5.handPose();
    bodyPose = await ml5.bodyPose("BlazePose");
    console.log("Models ready");

    setup();
};

const setup = async () => {
    ctx = $canvas.getContext('2d');

    const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480 }
    });

    video = document.createElement('video');
    video.srcObject = stream;
    video.play();

    $canvas.width = video.width = 640;
    $canvas.height = video.height = 480;

    handPose.detectStart(video, (results) => {
        hands = results;
    });

    bodyPose.detectStart(video, (results) => {
        poses = results;
    });

    setState(STATE_RUNNING);
};

// ==================== UTILITY FUNCTIES ====================

const mean = arr => arr.reduce((a, b) => a + b, 0) / arr.length;

const handBox = hand => {
    if (!hand?.keypoints?.length) return null;

    const xs = hand.keypoints.map(k => k.x);
    const ys = hand.keypoints.map(k => k.y);

    return {
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
        w: Math.max(...xs) - Math.min(...xs),
        h: Math.max(...ys) - Math.min(...ys),
        cx: mean(xs),
        cy: mean(ys),
        palmBase: hand.keypoints[0]
    };
};

const sideFromScreenX = (screenX, totalW) =>
    screenX < totalW / 2 ? 'links' : 'rechts';

const isFist = (hand) => {
    if (!hand?.keypoints?.length) return false;

    const box = handBox(hand);
    if (!box) return false;

    const wrist = hand.keypoints[0];
    const indexTip = hand.keypoints[8];
    const middleTip = hand.keypoints[12];
    const ringTip = hand.keypoints[16];
    const pinkyTip = hand.keypoints[20];

    const indexBase = hand.keypoints[5];
    const middleBase = hand.keypoints[9];
    const ringBase = hand.keypoints[13];
    const pinkyBase = hand.keypoints[17];

    const tipDistances = [indexTip, middleTip, ringTip, pinkyTip].map(tip => {
        const dx = tip.x - wrist.x;
        const dy = tip.y - wrist.y;
        return Math.sqrt(dx * dx + dy * dy);
    });

    const baseDistances = [indexBase, middleBase, ringBase, pinkyBase].map(base => {
        const dx = base.x - wrist.x;
        const dy = base.y - wrist.y;
        return Math.sqrt(dx * dx + dy * dy);
    });

    const avgTipDist = mean(tipDistances);
    const avgBaseDist = mean(baseDistances);
    const tipToBaseRatio = avgTipDist / avgBaseDist;

    return tipToBaseRatio < 1.6;
};

// ==================== PADDLE DETECTIE ====================

const isPaddlePosition = (boxA, boxB, handA, handB) => {
    const fistA = isFist(handA);
    const fistB = isFist(handB);

    if (!fistA || !fistB) return false;

    const distX = Math.abs(boxA.cx - boxB.cx);
    const distY = Math.abs(boxA.cy - boxB.cy);
    const totalDist = Math.sqrt(distX * distX + distY * distY);

    const avgSize = (Math.max(boxA.w, boxA.h) + Math.max(boxB.w, boxB.h)) / 2;
    const threshold = avgSize * 2.0;

    return totalDist < threshold;
};

const isInTopCenterZone = (x, y, w, h) => {
    const normX = x / w;
    const normY = y / h;
    return normY < STROKE_ZONES.TOP_CENTER.yMax &&
        normX > STROKE_ZONES.TOP_CENTER.xMin &&
        normX < STROKE_ZONES.TOP_CENTER.xMax;
};

const isInBottomSideZone = (x, y, w, h) => {
    const normX = x / w;
    const normY = y / h;
    return normY > STROKE_ZONES.BOTTOM_SIDE.yMin &&
        (normX < STROKE_ZONES.BOTTOM_SIDE.xEdge || normX > (1 - STROKE_ZONES.BOTTOM_SIDE.xEdge));
};

const trackPaddleStroke = (paddleX, paddleY) => {
    const inTopCenter = isInTopCenterZone(paddleX, paddleY, $canvas.width, $canvas.height);
    const inBottomSide = isInBottomSideZone(paddleX, paddleY, $canvas.width, $canvas.height);

    if (inTopCenter) {
        isInTopCenter = true;
    }

    if (isInTopCenter && inBottomSide) {
        strokeCount++;
        isInTopCenter = false;
        resetInactivityTimer();
    }

    lastPaddlePos = { x: paddleX, y: paddleY };
};

const resetStrokeTracking = () => {
    if (lastPaddlePos) {
        isInTopCenter = false;
        lastPaddlePos = null;
    }
};

// ==================== LEAN DETECTIE ====================

const normalizeName = (kp) => (kp.name || kp.part || "").toLowerCase();

const isTorsoKeypoint = (kp) => {
    const n = normalizeName(kp);
    return TORSO_KEYPOINT_NAMES.includes(n);
};

const getKeypoint = (pose, targetName) => {
    if (!pose || !pose.keypoints) return null;
    targetName = targetName.toLowerCase();

    for (const kp of pose.keypoints) {
        const name = normalizeName(kp);
        if (name === targetName && kp.confidence >= KEYPOINT_CONFIDENCE_THRESHOLD) {
            return kp;
        }
    }
    return null;
};

const mirrorKeypointX = (kp, width) => {
    if (!kp) return kp;
    return { ...kp, x: width - kp.x };
};

const mirrorPose = (pose, width) => {
    if (!pose) return null;
    const mirrored = { ...pose };

    if (pose.keypoints && Array.isArray(pose.keypoints)) {
        mirrored.keypoints = pose.keypoints.map((kp) => mirrorKeypointX(kp, width));
    }

    return mirrored;
};

const computeRawShoulderAngleDeg = (pose) => {
    if (!pose) return null;

    const leftEar = getKeypoint(pose, "left_ear");
    const rightEar = getKeypoint(pose, "right_ear");

    if (!leftEar || !rightEar) return null;

    // Bereken hoek tussen de oren (hoofd kanteling)
    const dx = rightEar.x - leftEar.x;
    const dy = rightEar.y - leftEar.y;

    // Bereken hoek ten opzichte van horizontaal
    const angleRad = Math.atan2(dy, dx);
    const angleDeg = (angleRad * 180) / Math.PI;

    // Normaliseer zodat 0° = recht overeind, positief = lean naar rechts, negatief = lean naar links
    return angleDeg;
};

const mapAngleToNormalized = (angleDeg) => {
    const absA = Math.abs(angleDeg);
    if (absA <= DEADZONE_DEG) return 0;

    let norm = absA / MAX_LEAN_DEG;
    norm = Math.min(1, norm);

    return angleDeg >= 0 ? norm : -norm;
};

const getRaftState = (leanInfo) => {
    if (!leanInfo) return "stable";
    const severity = Math.abs(leanInfo.normalized);

    if (severity >= FALL_THRESHOLD) return "fall";
    if (severity >= TURBULENCE_THRESHOLD) return "turbulent";
    return "stable";
};

// ==================== VISUALISATIE ====================

const drawLabelMirrored = (x, y, col, txt) => {
    ctx.save();

    if (MIRROR) {
        ctx.scale(-1, 1);
        ctx.translate(-$canvas.width, 0);
    }

    ctx.strokeStyle = 'rgba(0, 0, 0, 0.47)';
    ctx.lineWidth = 4;
    ctx.fillStyle = col;
    ctx.font = '14px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
    ctx.strokeText(txt, x, y);
    ctx.fillText(txt, x, y);

    ctx.restore();
};

const drawHands = () => {
    if (!hands.length) return;

    ctx.save();

    if (MIRROR) {
        ctx.scale(-1, 1);
        ctx.translate(-$canvas.width, 0);
    }

    hands.forEach(hand => {
        ctx.fillStyle = `rgb(${COLORS.LEFT.join(',')})`;
        hand.keypoints?.forEach(kp => {
            ctx.beginPath();
            ctx.arc(kp.x, kp.y, 4, 0, 2 * Math.PI);
            ctx.fill();
        });
    });

    ctx.restore();
};

const drawLRBars = (leanInfo) => {
    const w = $canvas.width;
    const h = $canvas.height;

    const barMaxHeight = 150;
    const barWidth = 40;
    const baseY = h - 30;

    let leftPower = 0.5;
    let rightPower = 0.5;

    if (leanInfo) {
        const n = leanInfo.normalized;
        const barInfluence = 0.4;

        leftPower = 0.5 - n * barInfluence;
        rightPower = 0.5 + n * barInfluence;

        leftPower = Math.max(0, Math.min(1, leftPower));
        rightPower = Math.max(0, Math.min(1, rightPower));
    }

    const leftHeight = barMaxHeight * leftPower;
    const rightHeight = barMaxHeight * rightPower;

    const leftX = 80;
    const rightX = w - 80 - barWidth;

    ctx.save();

    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.7)";
    ctx.beginPath();
    ctx.moveTo(leftX, baseY);
    ctx.lineTo(rightX + barWidth, baseY);
    ctx.stroke();

    ctx.fillStyle = "rgba(0, 150, 255, 0.7)";
    ctx.fillRect(leftX, baseY - leftHeight, barWidth, leftHeight);

    ctx.fillStyle = "rgba(255, 100, 0, 0.7)";
    ctx.fillRect(rightX, baseY - rightHeight, barWidth, rightHeight);

    ctx.fillStyle = "white";
    ctx.font = "16px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("L", leftX + barWidth / 2, baseY + 20);
    ctx.fillText("R", rightX + barWidth / 2, baseY + 20);

    ctx.font = "12px sans-serif";
    ctx.fillText(`${(leftPower * 100).toFixed(1)}%`, leftX + barWidth / 2, baseY - leftHeight - 8);
    ctx.fillText(`${(rightPower * 100).toFixed(1)}%`, rightX + barWidth / 2, baseY - rightHeight - 8);

    ctx.restore();
};

const drawCompass = (leanInfo) => {
    const w = $canvas.width;

    const radius = 50;
    const cx = w - radius - 20;
    const cy = 20 + radius;

    ctx.save();
    ctx.translate(cx, cy);

    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.7)";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, radius - 10);
    ctx.lineTo(0, -radius + 10);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.3)";
    ctx.stroke();

    let angleRad = 0;
    let angleText = "0°";

    if (leanInfo) {
        angleRad = (leanInfo.angleDeg * Math.PI) / 180;
        angleText = `${leanInfo.angleDeg.toFixed(1)}°`;
    }

    ctx.rotate(angleRad);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -radius + 15);
    ctx.strokeStyle = "rgba(0, 255, 150, 0.9)";
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.rotate(-angleRad);
    ctx.fillStyle = "white";
    ctx.font = "14px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("LEAN", 0, 5);
    ctx.fillText(angleText, 0, 22);

    ctx.restore();
};

const drawDangerOverlay = (leanInfo) => {
    if (!leanInfo) return;

    const severity = Math.abs(leanInfo.normalized);

    // Rode waarschuwing overlay wanneer je bijna aan breakpoint zit
    if (severity >= WARNING_THRESHOLD && severity < TURBULENCE_THRESHOLD) {
        const warningProgress = (severity - WARNING_THRESHOLD) / (TURBULENCE_THRESHOLD - WARNING_THRESHOLD);
        const alpha = 0.2 + 0.3 * warningProgress; // Oplopend van 0.2 naar 0.5

        ctx.save();
        ctx.fillStyle = `rgba(255, 50, 50, ${alpha})`;
        ctx.fillRect(0, 0, $canvas.width, $canvas.height);
        ctx.restore();
        return;
    }

    if (severity < TURBULENCE_THRESHOLD) return;

    let alpha;
    if (severity >= FALL_THRESHOLD) {
        alpha = 0.7;
    } else {
        const t = (severity - TURBULENCE_THRESHOLD) / (FALL_THRESHOLD - TURBULENCE_THRESHOLD);
        alpha = 0.15 + 0.35 * t;
    }

    ctx.save();
    ctx.fillStyle = `rgba(255, 0, 0, ${alpha})`;
    ctx.fillRect(0, 0, $canvas.width, $canvas.height);
    ctx.restore();
};

// ==================== HAND DETECTIE HANDLERS ====================

const handlePaddleDetection = () => {
    if (hands.length < 2) return null;

    const boxA = handBox(hands[0]);
    const boxB = handBox(hands[1]);
    if (!boxA || !boxB) return null;

    const isPeddel = isPaddlePosition(boxA, boxB, hands[0], hands[1]);
    if (!isPeddel) return null;

    const cx = (boxA.cx + boxB.cx) / 2;
    const cy = (boxA.cy + boxB.cy) / 2;
    const screenX = MIRROR ? ($canvas.width - cx) : cx;
    const side = sideFromScreenX(screenX, $canvas.width);

    trackPaddleStroke(screenX, cy);

    ctx.save();
    if (MIRROR) {
        ctx.scale(-1, 1);
        ctx.translate(-$canvas.width, 0);
    }
    ctx.strokeStyle = `rgb(${COLORS.PADDLE.join(',')})`;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(boxA.palmBase.x, boxA.palmBase.y);
    ctx.lineTo(boxB.palmBase.x, boxB.palmBase.y);
    ctx.stroke();
    ctx.restore();

    drawLabelMirrored(cx + 10, cy - 10, `rgb(${COLORS.PADDLE.join(',')})`, `PEDDEL ${side.toUpperCase()}`);

    return `Peddel: ${side}`;
};

const handleSingleHand = (hand, index) => {
    const box = handBox(hand);
    if (!box) return '';

    const screenX = MIRROR ? ($canvas.width - box.cx) : box.cx;
    const side = sideFromScreenX(screenX, $canvas.width);
    const colorArray = side === 'links' ? COLORS.LEFT : COLORS.RIGHT;
    const col = `rgb(${colorArray.join(',')})`;

    drawLabelMirrored(box.cx + 10, box.cy - 10, col, `Hand ${index + 1}: ${side.toUpperCase()}`);

    return `Hand ${index + 1}: ${side}`;
};

// ==================== DRAW LOOP ====================

const draw = () => {
    frameCount++;
    const currentTime = performance.now();

    if (currentTime - lastFPSTime >= 1000) {
        console.log(`FPS: ${frameCount}`);
        frameCount = 0;
        lastFPSTime = currentTime;
    }

    if (state === STATE_RUNNING && !gameCompleted) {
        const w = $canvas.width;
        const h = $canvas.height;

        ctx.clearRect(0, 0, w, h);

        // VIDEO GESPIEGELD TEKENEN
        ctx.save();
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(video, 0, 0, w, h);
        ctx.restore();

        drawHands();

        // LEAN DETECTIE
        let leanInfo = null;
        let raftState = "stable";

        if (poses && poses.length > 0) {
            const originalPose = poses[0];
            const pose = mirrorPose(originalPose, w);

            ctx.fillStyle = "red";
            if (pose.keypoints) {
                pose.keypoints.forEach((kp) => {
                    if (kp.confidence > KEYPOINT_CONFIDENCE_THRESHOLD && isTorsoKeypoint(kp)) {
                        ctx.beginPath();
                        ctx.arc(kp.x, kp.y, 6, 0, 2 * Math.PI);
                        ctx.fill();
                    }
                });
            }

            const rawAngle = computeRawShoulderAngleDeg(pose);

            if (rawAngle != null && !Number.isNaN(rawAngle)) {
                angleHistory.push(rawAngle);
                if (angleHistory.length > ANGLE_HISTORY_SIZE) {
                    angleHistory.shift();
                }

                const avgAngle = angleHistory.reduce((sum, a) => sum + a, 0) / angleHistory.length;

                if (baselineAngle === null && angleHistory.length >= BASELINE_FRAMES) {
                    baselineAngle = avgAngle;
                    console.log("Baseline angle set to", baselineAngle.toFixed(2));
                }

                const correctedAngle = baselineAngle !== null ? avgAngle - baselineAngle : avgAngle;
                const displayAngle = Math.max(-MAX_DISPLAY_LEAN_DEG, Math.min(MAX_DISPLAY_LEAN_DEG, correctedAngle));
                const normalized = mapAngleToNormalized(correctedAngle);

                leanInfo = { angleDeg: displayAngle, normalized };
                raftState = getRaftState(leanInfo);
            } else {
                angleHistory = [];
            }
        } else {
            angleHistory = [];
        }

        window.raftState = raftState;
        window.raftTilt = leanInfo ? leanInfo.normalized : 0;

        // Update river state gebaseerd op raft state (alleen na 5 slagen)
        if (strokeCount >= 5) {
            updateRiverState(raftState);
            // Toon lean overlays alleen als lean bruikbaar is EN niet in wild water
            if (!isWildRiverLocked) {
                drawLRBars(leanInfo);
                drawCompass(leanInfo);
                drawDangerOverlay(leanInfo);
            }
        }

        // PADDLE ZONES (debugging)
        ctx.strokeStyle = 'rgba(0, 255, 0, 0.3)';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);
        const topZone = STROKE_ZONES.TOP_CENTER;
        ctx.strokeRect(w * topZone.xMin, 0, w * (topZone.xMax - topZone.xMin), h * topZone.yMax);
        ctx.strokeStyle = 'rgba(255, 0, 0, 0.3)';
        const bottomY = h * STROKE_ZONES.BOTTOM_SIDE.yMin;
        const bottomH = h * (1 - STROKE_ZONES.BOTTOM_SIDE.yMin);
        ctx.strokeRect(0, bottomY, w * STROKE_ZONES.BOTTOM_SIDE.xEdge, bottomH);
        ctx.strokeRect(w * (1 - STROKE_ZONES.BOTTOM_SIDE.xEdge), bottomY, w * STROKE_ZONES.BOTTOM_SIDE.xEdge, bottomH);
        ctx.setLineDash([]);

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.moveTo(w / 2, 0);
        ctx.lineTo(w / 2, h);
        ctx.stroke();
        ctx.setLineDash([]);

        // PADDLE DETECTIE
        let resultText = '–';
        let isPeddelDetected = false;

        if (hands.length >= 2) {
            const peddelResult = handlePaddleDetection();
            if (peddelResult) {
                resultText = peddelResult;
                isPeddelDetected = true;
            } else {
                resultText = hands.slice(0, 2).map(handleSingleHand).join(' | ');
                resetStrokeTracking();
            }
        } else if (hands.length === 1) {
            resultText = handleSingleHand(hands[0], 0);
            resetStrokeTracking();
        } else {
            resetStrokeTracking();
        }

        // BRACE DETECTIE
        if (hands.length > 0) {
            updateBraceDetector(hands[0]);
        } else {
            updateBraceDetector(null);
        }

        // Teken guide zones voor brace alleen als we in wild water zitten
        if (isWildRiverLocked) {
            drawGuideZones();
        }

        // UPDATE HUD
        $count.textContent = isPeddelDetected ? 'JA' : 'NEE';
        $result.textContent = String(strokeCount);

        // UPDATE INSTRUCTIE TEKST
        if ($instructionText) {
            if (isWildRiverLocked) {
                $instructionText.textContent = "Ohnee, je bent uit de boot gevallen! Voer de brace beweging uit: push-down naar beneden op het scherm en pull-in naar je hoofd om terug in de boot te geraken.";
            } else if (strokeCount < 5) {
                $instructionText.textContent = "Maak 2 vuisten en hou ze boven elkaar. Beweeg met je vuisten van boven naar beneden zodat je een peddel beweging maakt.";
            } else {
                $instructionText.textContent = "Hou je hoofd stabiel en leun niet teveel naar links/rechts anders val je uit de boot. Blijf wel peddelen anders val je stil!";
            }
        }
    }

    requestAnimationFrame(draw);
};

// Text scramble functionaliteit
const setupTextScramble = () => {
    const tl = gsap.timeline({
        id: "text-scramble",
        defaults: { ease: "none" }
    });

    // Check if cursor exists before animating
    const cursorEl = document.querySelector("#scramble-cursor");
    if (cursorEl) {
        const cursorTl = gsap.timeline({ repeat: -1 });
        cursorTl
            .to("#scramble-cursor", {
                opacity: 0,
                duration: 0.5,
                ease: "none",
                delay: 0.2
            })
            .to("#scramble-cursor", {
                opacity: 1,
                duration: 0.5,
                ease: "none",
                delay: 0.2
            });
        tl.add(cursorTl);
    }

    gsap.set("#scramble-text-original", {
        opacity: 0
    });

    tl.to("#scramble-text-1", {
        scrambleText: {
            text: "In dit spel zie je direct ",
            chars: "lowerCase"
        },
        duration: 2
    })
        .to("#scramble-text-2", {
            scrambleText: {
                text: "hoe jouw peddelritme de rivier beïnvloedt.",
                chars: "lowercase",
                speed: 0.4
            },
            duration: 2
        })
        .to("#scramble-text-3", {
            scrambleText: { text: "Goed ritme houdt de boot stabiel,", chars: "0123456789" },
            duration: 2
        })
        .to("#scramble-text-4", {
            scrambleText: { text: "onregelmatigheid maakt het wild.", chars: "upperCase", speed: 0.3 },
            duration: 1
        });
};

const handleClick = () => {
    const tl = gsap.getById("text-scramble");
    if (tl) tl.play(0);
};

// ScrollTrigger animaties
const setupScrollAnimations = () => {
    // Check if elements exist before setting up ScrollTrigger
    const sceneWrapper = document.querySelector('.scene-wrapper');
    if (!sceneWrapper) {
        console.log('No .scene-wrapper found, skipping ScrollTrigger setup');
        return;
    }

    setInitialStates();
    const tl = createScrollTimeline();
    animatePhaseOne(tl);
    animatePhaseTwo(tl);
    animatePhaseThree(tl);
};

const setInitialStates = () => {
    const topSection = document.querySelector('.final-section--top');
    const bottomSection = document.querySelector('.final-section--bottom');

    if (topSection) gsap.set('.final-section--top', { opacity: 0, y: 40 });
    if (bottomSection) gsap.set('.final-section--bottom', { opacity: 0, y: 40 });
};

const createScrollTimeline = () => {
    const tl = gsap.timeline({
        scrollTrigger: {
            trigger: '.scene-wrapper',
            start: 'top top',
            end: '+=3000',
            pin: true,
            scrub: true,
            anticipatePin: 1,
        },
        defaults: { ease: 'none' },
    });

    return tl;
};

const animatePhaseOne = (tl) => {
    tl.to('.layer-raft', { rotation: -5, yPercent: -5, duration: 0.8 }, 0)
        .to('.layer-river', { yPercent: -8, duration: 0.8 }, 0)
        .to('.layer-noise', { opacity: 0.35, duration: 0.8 }, 0)
        .to('.overlay-text', { opacity: 0, yPercent: -10, duration: 0.6 }, 0.15);
};

const animatePhaseTwo = (tl) => {
    tl.to('.layer-bg', { opacity: 0, duration: 0.8 }, 0.4)
        .to('.layer-river', { yPercent: -60, duration: 1 }, 0.8)
        .to('.layer-raft', { rotation: 10, yPercent: -12, duration: 1 }, 0.8)
        .to('.layer-noise', { opacity: 0.75, duration: 1 }, 0.8);
};

const animatePhaseThree = (tl) => {
    tl.to('.layer-river', { yPercent: -100, xPercent: 0, duration: 1 }, 1.9)
        .to('.layer-raft', { rotation: -15, yPercent: -6, duration: 1 }, 1.9)
        .to('.layer-noise', { opacity: 1, duration: 1 }, 1.9)
        .to('.final-section--top', { opacity: 1, y: 0, duration: 0.8, ease: 'power1.out' }, 2.3)
        .to('.final-section--bottom', { opacity: 1, y: 0, duration: 0.8, ease: 'power1.out' }, 2.3);
};

const setupModalScramble = () => {
    const tl = gsap.timeline({
        defaults: { ease: "none" }
    });

    tl.to("#modal-text-1", {
        scrambleText: {
            text: "We starten in rustig water. Maak met beide handen een vuist, leg ze over elkaar en beweeg ze van je hoofd naar beneden, naar links of rechts: zo peddel je. Doe je het goed, dan begint het water onder je bootje te bewegen.",
            chars: "lowerCase",
            speed: 0.2
        },
        duration: 5
    })
        .to("#modal-text-2", {
            scrambleText: {
                text: "Let op: als je stopt met peddelen, val je stil. Leun je te veel naar één kant, dan wordt het water onrustig en kun je uit je boot vallen.",
                chars: "upperCase",
                speed: 0.2
            },
            duration: 4
        }, "-=1");
};

const setBraceState = (value) => {
    if (braceState === value) return;
    console.log("braceState →", value);
    braceState = value;
    lastStateChange = performance.now();
    if ($braceState) $braceState.textContent = braceState;

    // Dispatch event when brace is successful
    if (value === BRACE_SUCCESS) {
        console.log('[Brace] Dispatching ml:brace event');
        window.dispatchEvent(new CustomEvent('ml:brace'));
        unlockWildRiver(); // Unlock wild river bij succesvolle brace
    }
};

// ---------- Helper om pols te pakken ----------

function getWrist(hand) {
    if (!hand || !hand.keypoints || hand.keypoints.length === 0) return null;

    // in de meeste builds is keypoints[0] de pols
    const named = hand.keypoints.find((kp) => kp.name === "wrist");
    return named || hand.keypoints[0];
}

// ---------- Brace detector (alleen op polspositie) ----------

function updateBraceDetector(firstHand) {
    const now = performance.now();

    // Geen hand → na tijdje terug naar idle
    if (!firstHand) {
        if (now - lastStateChange > 1500 && braceState !== BRACE_IDLE) {
            setBraceState(BRACE_IDLE);
        }
        return;
    }

    const wrist = getWrist(firstHand);
    if (!wrist) return;

    const canvasW = $canvas.width;
    const canvasH = $canvas.height;

    const wristXNorm = wrist.x / canvasW; // 0 = links, 1 = rechts
    const wristYNorm = wrist.y / canvasH; // 0 = boven, 1 = onder

    // thresholds – kun je achteraf tweaken
    const PUSH_DOWN_ENTER = 0.70; // hand duidelijk laag
    const PULL_IN_ENTER = 0.55;   // terug omhoog
    const CENTER_Y_MIN = 0.35;
    const CENTER_Y_MAX = 0.65;
    const CENTER_X_MIN = 0.30;
    const CENTER_X_MAX = 0.70;

    switch (braceState) {
        case BRACE_IDLE:
            // Stap 1: hand omlaag
            if (wristYNorm > PUSH_DOWN_ENTER) {
                setBraceState(BRACE_PUSH_DOWN);
            }
            break;

        case BRACE_PUSH_DOWN:
            // Stap 2: pols weer omhoog
            if (wristYNorm < PULL_IN_ENTER) {
                setBraceState(BRACE_PULL_IN);
            }
            // Als hand heel hoog weggaat (gebaar afgebroken) → reset
            if (wristYNorm < 0.25) {
                setBraceState(BRACE_IDLE);
            }
            break;

        case BRACE_PULL_IN:
            // Stap 3: richting "torso" = ongeveer midden van het beeld
            const nearCenter =
                wristYNorm > CENTER_Y_MIN &&
                wristYNorm < CENTER_Y_MAX &&
                wristXNorm > CENTER_X_MIN &&
                wristXNorm < CENTER_X_MAX;

            if (nearCenter) {
                setBraceState(BRACE_SUCCESS);
            }
            // Als je weer helemaal naar beneden zakt → gebaar opnieuw beginnen
            if (wristYNorm > 0.85) {
                setBraceState(BRACE_IDLE);
            }
            break;

        case BRACE_SUCCESS:
            // succes kort tonen, dan resetten
            if (now - lastStateChange > 1000) {
                setBraceState(BRACE_IDLE);
            }
            break;
    }
}

// ---------- Draw guide zones ----------

function drawGuideZones() {
    const canvasW = $canvas.width;
    const canvasH = $canvas.height;

    // Same thresholds as detector
    const PUSH_DOWN_ENTER = 0.70;
    const PULL_IN_ENTER = 0.55;
    const CENTER_Y_MIN = 0.35;
    const CENTER_Y_MAX = 0.65;
    const CENTER_X_MIN = 0.30;
    const CENTER_X_MAX = 0.70;

    ctx.save();

    // Zone 1: PUSH DOWN (bottom zone - red)
    if (braceState === BRACE_IDLE) {
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = "rgba(255, 100, 100, 1)";
        ctx.fillRect(0, canvasH * PUSH_DOWN_ENTER, canvasW, canvasH * (1 - PUSH_DOWN_ENTER));

        ctx.globalAlpha = 1;
        ctx.fillStyle = "white";
        ctx.font = "bold 16px sans-serif";
        ctx.textAlign = "center";
        // Mirror text manually by drawing it reversed
        ctx.scale(-1, 1);
        ctx.fillText("1️⃣ Push Down", -canvasW / 2, canvasH * 0.85);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    // Zone 2: PULL UP (middle-top zone - orange)
    if (braceState === BRACE_PUSH_DOWN) {
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = "rgba(255, 180, 100, 1)";
        ctx.fillRect(0, 0, canvasW, canvasH * PULL_IN_ENTER);

        ctx.globalAlpha = 1;
        ctx.fillStyle = "white";
        ctx.font = "bold 16px sans-serif";
        ctx.textAlign = "center";
        ctx.scale(-1, 1);
        ctx.fillText("2️⃣ Pull Up", -canvasW / 2, canvasH * 0.45);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    // Zone 3: CENTER (brace position - green)
    if (braceState === BRACE_PULL_IN) {
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = "rgba(100, 255, 100, 1)";
        const centerX = canvasW * CENTER_X_MIN;
        const centerY = canvasH * CENTER_Y_MIN;
        const centerW = canvasW * (CENTER_X_MAX - CENTER_X_MIN);
        const centerH = canvasH * (CENTER_Y_MAX - CENTER_Y_MIN);
        ctx.fillRect(centerX, centerY, centerW, centerH);

        ctx.globalAlpha = 1;
        ctx.fillStyle = "white";
        ctx.font = "bold 16px sans-serif";
        ctx.textAlign = "center";
        ctx.scale(-1, 1);
        ctx.fillText("3️⃣ Brace (Center)", -canvasW / 2, canvasH / 2);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    // SUCCESS - full green overlay
    if (braceState === BRACE_SUCCESS) {
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = "rgba(0, 255, 0, 1)";
        ctx.fillRect(0, 0, canvasW, canvasH);

        ctx.globalAlpha = 1;
        ctx.fillStyle = "white";
        ctx.font = "bold 24px sans-serif";
        ctx.textAlign = "center";
        ctx.scale(-1, 1);
        ctx.fillText("✅ BRACE SUCCESS!", -canvasW / 2, canvasH / 2);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    ctx.restore();
}

// Text scramble functionaliteit

const init = () => {
    gsap.registerPlugin(DrawSVGPlugin, MotionPathHelper, ScrambleTextPlugin, ScrollTrigger, RoughEase);
    setupTextScramble();
    setupScrollAnimations();
    document.onclick = handleClick;

    const calibrateBtn = document.querySelector('.start__btn');
    if (calibrateBtn) {
        calibrateBtn.addEventListener('click', () => {
            // Toon game sectie en modal
            const gameWrapper = document.querySelector('.game-scene-wrapper');
            const modal = document.querySelector('#modal');

            if (gameWrapper) {
                gameWrapper.style.display = 'block';
            }
            if (modal) {
                modal.classList.add('show');
                modal.classList.remove('hidden');
                setupModalScramble();
            }
        });
    }

    // Game code alleen als elementen bestaan
    const $canvasEl = document.querySelector('#canvas');
    if ($canvasEl) {
        riverLoop();
        $canvas = $canvasEl;
        $state = document.querySelector('#state');
        $count = document.querySelector('#count');
        $result = document.querySelector('#result');
        $braceState = document.querySelector('#brace-state');
        $instructionText = document.querySelector('#instruction-text');
        $storyboard = document.querySelector('#storyboard6');

        const modal = document.querySelector('#modal');
        const startBtn = document.querySelector('#start-btn');

        if (startBtn) {
            startBtn.addEventListener('click', () => {
                modal.classList.add('hidden');
                preload();
            });
        }

        // Restart button handler
        const restartBtn = document.querySelector('#restart-btn');
        if (restartBtn) {
            restartBtn.addEventListener('click', () => {
                location.reload(); // Herlaad de pagina om opnieuw te beginnen
            });
        }
    }

    // Restart buttons (completion modal + storyboard)
    const restartBtn = document.querySelector('#restart-btn');
    const restartStoryboardBtn = document.querySelector('#restart-storyboard-btn');
    const restartHandler = () => location.reload();

    if (restartBtn) restartBtn.addEventListener('click', restartHandler);
    if (restartStoryboardBtn) restartStoryboardBtn.addEventListener('click', restartHandler);
};

init();