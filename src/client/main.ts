import { ActorState, Species } from "../sim/entities/pool.ts";
import { CommToken } from "../sim/social/communication.ts";
import { StructureKind } from "../sim/world/overlays.ts";
import {
  decodeChunkMeshFrame,
  type ClientMessage,
  type ServerStateFrame,
} from "../server/protocol.ts";
import { DiegeticHud } from "./hud.ts";
import { WebGpuRenderer, type CameraState } from "./renderer.ts";

async function boot(): Promise<void> {
  const canvas = document.getElementById("gpu-canvas") as HTMLCanvasElement;
  const overlay = document.getElementById("start-overlay")!;
  const statusEl = document.getElementById("start-status")!;

  let renderer: WebGpuRenderer;
  try {
    renderer = await WebGpuRenderer.create(canvas);
  } catch (err) {
    statusEl.textContent = err instanceof Error ? err.message : String(err);
    statusEl.style.color = "#ff8570";
    return;
  }

  const hud = new DiegeticHud();
  const camera: CameraState = {
    x: 256,
    y: 42,
    z: 256,
    yaw: 0,
    pitch: -0.1,
    walkPhase: 0,
    swingRight: 0,
    swingLeft: 0,
  };

  let latestState: ServerStateFrame | null = null;
  let targetCamX = camera.x;
  let targetCamY = camera.y;
  let targetCamZ = camera.z;
  let hasInitialPos = false;
  let prevViewerEntityId = 0;
  let prevViewerHealthFrac = 1;
  let hitFlash = 0;

  const keys = new Set<string>();
  let pointerLocked = false;
  let radialOpen = false;

  const applyStateFrame = (frame: ServerStateFrame): void => {
    const prevName = prevViewerEntityId > 0 ? (latestState?.actorNames[prevViewerEntityId] ?? "Your ancestor") : "";
    latestState = frame;

    // Detect heir possession transfer after death
    if (prevViewerEntityId > 0 && frame.viewerEntityId > 0 && frame.viewerEntityId !== prevViewerEntityId) {
      const heirName = frame.actorNames[frame.viewerEntityId] ?? "your heir";
      hud.showBanner(`${prevName} has fallen — you now walk as ${heirName}`, 5500);
      hasInitialPos = false;
      hitFlash = 0.85;
      prevViewerHealthFrac = frame.viewerHealthFrac;
    } else if (frame.viewerEntityId === prevViewerEntityId && frame.viewerHealthFrac < prevViewerHealthFrac - 0.02) {
      // Took a combat hit -> crimson hit-flash & subtle camera jolt
      hitFlash = Math.min(1, hitFlash + 0.75);
      camera.pitch = Math.min(1.45, camera.pitch + 0.07);
    }

    prevViewerEntityId = frame.viewerEntityId;
    prevViewerHealthFrac = frame.viewerHealthFrac;

    const viewerRig = frame.rigs.find((r) => r.entityId === frame.viewerEntityId);
    if (viewerRig) {
      targetCamX = viewerRig.x;
      targetCamY = viewerRig.y + frame.viewerEyeHeight;
      targetCamZ = viewerRig.z;
      if (!hasInitialPos) {
        camera.x = targetCamX;
        camera.y = targetCamY;
        camera.z = targetCamZ;
        camera.yaw = viewerRig.yaw;
        hasInitialPos = true;
      }
    }
  };

  let sendMsg: (msg: ClientMessage) => void = () => {};

  const startLocalWorker = (): void => {
    statusEl.textContent = "Starting in-browser 20 Hz simulation worker...";
    const params = new URLSearchParams(location.search);
    const seed = Number(params.get("seed") ?? 1337);
    const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    sendMsg = (msg) => worker.postMessage(msg);

    worker.addEventListener("message", (ev) => {
      const data = ev.data as
        | { type: "status"; text: string }
        | { type: "ready" }
        | { type: "chunk"; buffer: ArrayBuffer }
        | ServerStateFrame;
      if (data.type === "status") {
        statusEl.textContent = data.text;
      } else if (data.type === "ready") {
        statusEl.textContent = "Valley ready (in-browser WebGPU) — click anywhere to enter";
      } else if (data.type === "chunk") {
        const decoded = decodeChunkMeshFrame(data.buffer);
        if (decoded) {
          renderer.upsertChunkMesh(decoded.chunkIdx, decoded.vertices, decoded.indices);
        }
      } else if (data.type === "state") {
        applyStateFrame(data);
      }
    });

    worker.postMessage({ type: "init", seed, chunkRadius: 5 });
  };

  const params = new URLSearchParams(location.search);
  const forceLocal = params.get("local") === "1";
  const isLocalHost = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  const useWebSocket = !forceLocal && (params.get("ws") === "1" || isLocalHost);

  if (useWebSocket) {
    const wsProto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${wsProto}//${location.host}/ws`);
    ws.binaryType = "arraybuffer";
    let opened = false;

    sendMsg = (msg) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    };

    ws.addEventListener("open", () => {
      opened = true;
      statusEl.textContent = "Connected to Bun server — click anywhere to enter the valley";
    });

    ws.addEventListener("error", () => {
      if (!opened) {
        startLocalWorker();
      }
    });

    ws.addEventListener("message", (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        const decoded = decodeChunkMeshFrame(ev.data);
        if (decoded) {
          renderer.upsertChunkMesh(decoded.chunkIdx, decoded.vertices, decoded.indices);
        }
        return;
      }
      if (typeof ev.data === "string") {
        const frame = JSON.parse(ev.data) as ServerStateFrame;
        if (frame.type === "state") applyStateFrame(frame);
      }
    });
  } else {
    startLocalWorker();
  }

  /** Finds the closest entity under the player's first-person crosshair within maxRange. */
  function pickCrosshairEntity(maxRange = 6.5, includeDead = false): number {
    if (!latestState) return 0;
    const dirX = Math.cos(camera.pitch) * Math.cos(camera.yaw);
    const dirY = Math.sin(camera.pitch);
    const dirZ = Math.cos(camera.pitch) * Math.sin(camera.yaw);

    let bestId = 0;
    let bestDist = maxRange;
    for (const rig of latestState.rigs) {
      if (rig.entityId === latestState.viewerEntityId) continue;
      if (!includeDead && rig.state === ActorState.Dead) continue;
      const aimHeight =
        rig.state === ActorState.Dead
          ? 0.35
          : rig.species === Species.Mammoth
            ? 1.45
            : rig.species === Species.Human
              ? 1.1
              : 0.7;
      const dx = rig.x - camera.x;
      const dy = (rig.y + aimHeight) - camera.y;
      const dz = rig.z - camera.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > bestDist || dist < 0.2) continue;
      const dot = (dx * dirX + dy * dirY + dz * dirZ) / dist;
      const minDot = rig.species === Species.Mammoth ? 0.86 : 0.92;
      if (dot > minDot) {
        bestDist = dist;
        bestId = rig.entityId;
      }
    }
    return bestId;
  }

  overlay.addEventListener("click", () => {
    canvas.requestPointerLock();
  });

  document.addEventListener("pointerlockchange", () => {
    pointerLocked = document.pointerLockElement === canvas;
    overlay.style.display = pointerLocked || radialOpen ? "none" : "flex";
  });

  document.addEventListener("mousemove", (e) => {
    if (!pointerLocked) return;
    camera.yaw += e.movementX * 0.0024;
    camera.pitch = Math.max(-1.45, Math.min(1.45, camera.pitch - e.movementY * 0.0024));
  });

  window.addEventListener("keydown", (e) => {
    if (e.code === "F3") {
      e.preventDefault();
      hud.toggleDev();
      return;
    }
    if (e.code === "KeyQ" && !e.repeat) {
      radialOpen = true;
      hud.setRadialVisible(true);
      if (document.pointerLockElement) document.exitPointerLock();
      return;
    }
    if (!pointerLocked) return;
    keys.add(e.code);

    if (e.code === "KeyC") {
      camera.swingLeft = 1;
      camera.swingRight = 1;
      sendMsg({ type: "action", action: { type: "craft_hands" } });
    } else if (e.code === "KeyE") {
      camera.swingLeft = 1;
      sendMsg({ type: "action", action: { type: "eat" } });
    } else if (e.code === "KeyT") {
      const targetId = pickCrosshairEntity(5.0);
      if (targetId > 0) {
        camera.swingRight = 1;
        sendMsg({ type: "action", action: { type: "tend_wounds", patientEntityId: targetId } });
      }
    }
  });

  window.addEventListener("keyup", (e) => {
    keys.delete(e.code);
    if (e.code === "KeyQ") {
      radialOpen = false;
      hud.setRadialVisible(false);
    }
  });

  canvas.addEventListener("mousedown", (e) => {
    if (!pointerLocked) {
      canvas.requestPointerLock();
      return;
    }
    const targetId = pickCrosshairEntity(4.2);
    if (e.button === 0) {
      camera.swingRight = 1;
      if (targetId > 0) {
        sendMsg({ type: "action", action: { type: "attack", targetEntityId: targetId } });
      } else {
        // Dig soft earth directly in front of look vector
        const dx = Math.cos(camera.pitch) * Math.cos(camera.yaw);
        const dy = Math.sin(camera.pitch);
        const dz = Math.cos(camera.pitch) * Math.sin(camera.yaw);
        sendMsg({
          type: "action",
          action: {
            type: "dig",
            x: Math.floor(camera.x + dx * 2.2),
            y: Math.floor(camera.y + dy * 2.2),
            z: Math.floor(camera.z + dz * 2.2),
          },
        });
      }
    } else if (e.button === 2) {
      camera.swingLeft = 1;
      if (targetId > 0) {
        sendMsg({ type: "action", action: { type: "share_meat", recipientId: targetId } });
      } else {
        sendMsg({ type: "action", action: { type: "eat" } });
      }
    }
  });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  // Radial wheel buttons (proto-utterances & contextual actions)
  document.querySelectorAll<HTMLButtonElement>("[data-radial]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const kind = btn.dataset.radial!;
      const targetId = pickCrosshairEntity(12);
      const fx = Math.floor(camera.x + Math.cos(camera.yaw) * 2.2);
      const fy = Math.floor(camera.y - 1.4);
      const fz = Math.floor(camera.z + Math.sin(camera.yaw) * 2.2);

      switch (kind) {
        case "alarm":
          sendMsg({ type: "action", action: { type: "communicate", tokens: [CommToken.Alarm, CommToken.Predator] } });
          break;
        case "groom":
          sendMsg({ type: "action", action: { type: "communicate", tokens: [CommToken.Groom, CommToken.Self], subjectEntityId: targetId } });
          break;
        case "share":
          sendMsg({ type: "action", action: { type: "communicate", tokens: [CommToken.Share, CommToken.Food], subjectEntityId: targetId } });
          break;
        case "rally":
          sendMsg({ type: "action", action: { type: "communicate", tokens: [CommToken.Rally, CommToken.Prey], subjectEntityId: targetId } });
          break;
        case "windbreak":
          sendMsg({ type: "action", action: { type: "build", kind: StructureKind.DryStoneWall, x: fx, y: fy, z: fz } });
          break;
        case "bedding":
          sendMsg({ type: "action", action: { type: "build", kind: StructureKind.Bedding, x: fx, y: fy, z: fz } });
          break;
      }
      radialOpen = false;
      hud.setRadialVisible(false);
      canvas.requestPointerLock();
    });
  });

  // Send movement & look vector to headless simulation at 20 Hz
  setInterval(() => {
    if (!pointerLocked) return;
    let fwd = 0;
    let strafe = 0;
    if (keys.has("KeyW")) fwd += 1;
    if (keys.has("KeyS")) fwd -= 1;
    if (keys.has("KeyD")) strafe += 1;
    if (keys.has("KeyA")) strafe -= 1;

    const stealth = keys.has("ShiftLeft") || keys.has("ShiftRight");
    const speed = stealth ? 2.4 : 4.8;
    const sinY = Math.sin(camera.yaw);
    const cosY = Math.cos(camera.yaw);
    let vx = cosY * fwd - sinY * strafe;
    let vz = sinY * fwd + cosY * strafe;
    const len = Math.hypot(vx, vz);
    if (len > 1e-3) {
      vx = (vx / len) * speed;
      vz = (vz / len) * speed;
    }

    sendMsg({ type: "look", yaw: camera.yaw });
    sendMsg({
      type: "action",
      action: {
        type: "move",
        vx,
        vz,
        jump: keys.has("Space"),
        stealth,
      },
    });
  }, 50);

  // 60+ FPS pure WebGPU render loop
  let lastT = performance.now();
  let fpsSmooth = 60;

  function frame(now: number): void {
    const dt = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;
    fpsSmooth = fpsSmooth * 0.9 + (dt > 0 ? 1 / dt : 60) * 0.1;

    // Smooth camera interpolation toward 20 Hz authoritative server position
    const alpha = Math.min(1, dt * 16);
    const prevX = camera.x;
    const prevZ = camera.z;
    camera.x += (targetCamX - camera.x) * alpha;
    camera.y += (targetCamY - camera.y) * alpha;
    camera.z += (targetCamZ - camera.z) * alpha;

    const moved = Math.hypot(camera.x - prevX, camera.z - prevZ);
    if (moved > 0.002) {
      camera.walkPhase += moved * 3.8;
    }
    camera.swingRight = Math.max(0, camera.swingRight - dt * 4.5);
    camera.swingLeft = Math.max(0, camera.swingLeft - dt * 4.5);
    hitFlash = Math.max(0, hitFlash - dt * 2.6);

    renderer.render(camera, latestState, now * 0.001);

    if (latestState) {
      const crosshairTarget = pickCrosshairEntity(10, true);
      hud.update(
        latestState,
        renderer.currentViewProj,
        canvas.clientWidth,
        canvas.clientHeight,
        fpsSmooth,
        renderer.loadedChunkCount,
        crosshairTarget,
        hitFlash,
      );
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

boot();
