import { ActorState, Species } from "../sim/entities/pool.ts";
import { ItemTypeId } from "../sim/items/types.ts";
import type { RigInstance } from "../render/rig.ts";
import type { ServerStateFrame } from "../server/protocol.ts";
import { lookAtRH, multiplyMat4, perspectiveZO } from "./math.ts";
import { BOX_WGSL, CHUNK_WGSL } from "./shaders.ts";

// Minimal WebGPU type declarations so Bun/TS strict mode works without extra @webgpu/types npm install
/* eslint-disable @typescript-eslint/no-explicit-any */
type GPUAny = any;

interface GpuChunkEntry {
  vbuf: GPUAny;
  ibuf: GPUAny;
  indexCount: number;
  originBuf: GPUAny;
  bindGroup: GPUAny;
}

const MAX_BOX_INSTANCES = 2048;
const FLOATS_PER_BOX = 12; // posYaw(4) + scalePitch(4) + colorEmissive(4)

function createUnitCubeGeometry(): { verts: Float32Array; indices: Uint16Array } {
  // 24 vertices (pos3 + normal3) for crisp flat-shaded voxel boxes
  const verts = new Float32Array([
    // +X
    0.5, -0.5, 0.5, 1, 0, 0,  0.5, -0.5, -0.5, 1, 0, 0,  0.5, 0.5, -0.5, 1, 0, 0,  0.5, 0.5, 0.5, 1, 0, 0,
    // -X
    -0.5, -0.5, -0.5, -1, 0, 0,  -0.5, -0.5, 0.5, -1, 0, 0,  -0.5, 0.5, 0.5, -1, 0, 0,  -0.5, 0.5, -0.5, -1, 0, 0,
    // +Y
    -0.5, 0.5, 0.5, 0, 1, 0,  0.5, 0.5, 0.5, 0, 1, 0,  0.5, 0.5, -0.5, 0, 1, 0,  -0.5, 0.5, -0.5, 0, 1, 0,
    // -Y
    -0.5, -0.5, -0.5, 0, -1, 0,  0.5, -0.5, -0.5, 0, -1, 0,  0.5, -0.5, 0.5, 0, -1, 0,  -0.5, -0.5, 0.5, 0, -1, 0,
    // +Z
    -0.5, -0.5, 0.5, 0, 0, 1,  0.5, -0.5, 0.5, 0, 0, 1,  0.5, 0.5, 0.5, 0, 0, 1,  -0.5, 0.5, 0.5, 0, 0, 1,
    // -Z
    0.5, -0.5, -0.5, 0, 0, -1,  -0.5, -0.5, -0.5, 0, 0, -1,  -0.5, 0.5, -0.5, 0, 0, -1,  0.5, 0.5, -0.5, 0, 0, -1,
  ]);
  const indices = new Uint16Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11,
    12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19,
    20, 21, 22, 20, 22, 23,
  ]);
  return { verts, indices };
}

export interface CameraState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  walkPhase: number;
  swingRight: number; // 0..1
  swingLeft: number;  // 0..1
}

export class WebGpuRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly device: GPUAny;
  private readonly context: GPUAny;
  private readonly format: string;
  private depthTex: GPUAny;
  private depthW = 0;
  private depthH = 0;

  private readonly chunkPipeline: GPUAny;
  private readonly chunkFrameBuf: GPUAny;
  private readonly chunkFrameBindGroup: GPUAny;
  private readonly chunkOriginLayout: GPUAny;
  private readonly chunks = new Map<number, GpuChunkEntry>();

  private readonly boxPipeline: GPUAny;
  private readonly boxCubeVbuf: GPUAny;
  private readonly boxCubeIbuf: GPUAny;
  private readonly worldBoxUniformBuf: GPUAny;
  private readonly worldBoxBindGroup: GPUAny;
  private readonly worldBoxInstBuf: GPUAny;
  private readonly handBoxUniformBuf: GPUAny;
  private readonly handBoxBindGroup: GPUAny;
  private readonly handBoxInstBuf: GPUAny;

  private readonly worldBoxData = new Float32Array(MAX_BOX_INSTANCES * FLOATS_PER_BOX);
  private readonly handBoxData = new Float32Array(64 * FLOATS_PER_BOX);

  private lastViewProj = new Float32Array(16);

  private constructor(
    canvas: HTMLCanvasElement,
    device: GPUAny,
    context: GPUAny,
    format: string,
  ) {
    this.canvas = canvas;
    this.device = device;
    this.context = context;
    this.format = format;

    const GPUBufferUsage = (globalThis as GPUAny).GPUBufferUsage;
    const GPUShaderStage = (globalThis as GPUAny).GPUShaderStage;

    // 1. Chunk Pipeline (unpacks 2 x u32 vertices directly in WGSL)
    const chunkModule = device.createShaderModule({ code: CHUNK_WGSL });
    const chunkFrameLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } }],
    });
    this.chunkOriginLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "uniform" } }],
    });

    this.chunkPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [chunkFrameLayout, this.chunkOriginLayout] }),
      vertex: {
        module: chunkModule,
        entryPoint: "vsMain",
        buffers: [{
          arrayStride: 8,
          attributes: [
            { shaderLocation: 0, offset: 0, format: "uint32" },
            { shaderLocation: 1, offset: 4, format: "uint32" },
          ],
        }],
      },
      fragment: {
        module: chunkModule,
        entryPoint: "fsMain",
        targets: [{ format }],
      },
      primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" },
      depthStencil: { format: "depth24plus", depthWriteEnabled: true, depthCompare: "less" },
    });

    // FrameUniforms: mat4 (64B) + 3 * vec4 (48B) = 112B -> pad to 128B
    this.chunkFrameBuf = device.createBuffer({
      size: 128,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.chunkFrameBindGroup = device.createBindGroup({
      layout: chunkFrameLayout,
      entries: [{ binding: 0, resource: { buffer: this.chunkFrameBuf } }],
    });

    // 2. Instanced Voxel Box Pipeline (rigs, blood decals, first-person dual hands)
    const boxModule = device.createShaderModule({ code: BOX_WGSL });
    const boxUniformLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } }],
    });

    this.boxPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [boxUniformLayout] }),
      vertex: {
        module: boxModule,
        entryPoint: "vsMain",
        buffers: [
          {
            arrayStride: 24,
            stepMode: "vertex",
            attributes: [
              { shaderLocation: 0, offset: 0, format: "float32x3" },
              { shaderLocation: 1, offset: 12, format: "float32x3" },
            ],
          },
          {
            arrayStride: FLOATS_PER_BOX * 4,
            stepMode: "instance",
            attributes: [
              { shaderLocation: 2, offset: 0, format: "float32x4" },
              { shaderLocation: 3, offset: 16, format: "float32x4" },
              { shaderLocation: 4, offset: 32, format: "float32x4" },
            ],
          },
        ],
      },
      fragment: {
        module: boxModule,
        entryPoint: "fsMain",
        targets: [{ format }],
      },
      primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" },
      depthStencil: { format: "depth24plus", depthWriteEnabled: true, depthCompare: "less" },
    });

    const cube = createUnitCubeGeometry();
    this.boxCubeVbuf = device.createBuffer({
      size: cube.verts.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.boxCubeVbuf, 0, cube.verts);

    this.boxCubeIbuf = device.createBuffer({
      size: cube.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.boxCubeIbuf, 0, cube.indices);

    this.worldBoxUniformBuf = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.worldBoxBindGroup = device.createBindGroup({
      layout: boxUniformLayout,
      entries: [{ binding: 0, resource: { buffer: this.worldBoxUniformBuf } }],
    });
    this.worldBoxInstBuf = device.createBuffer({
      size: this.worldBoxData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    this.handBoxUniformBuf = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.handBoxBindGroup = device.createBindGroup({
      layout: boxUniformLayout,
      entries: [{ binding: 0, resource: { buffer: this.handBoxUniformBuf } }],
    });
    this.handBoxInstBuf = device.createBuffer({
      size: this.handBoxData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
  }

  static async create(canvas: HTMLCanvasElement): Promise<WebGpuRenderer> {
    const gpu = (navigator as GPUAny).gpu;
    if (!gpu) {
      throw new Error("WebGPU is not supported in this browser. Please use Chrome/Edge 113+ or Firefox/Safari with WebGPU enabled.");
    }
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) {
      throw new Error("Failed to acquire a WebGPU adapter.");
    }
    const device = await adapter.requestDevice();
    const context = canvas.getContext("webgpu") as GPUAny;
    const format = gpu.getPreferredCanvasFormat() as string;
    context.configure({ device, format, alphaMode: "opaque" });
    return new WebGpuRenderer(canvas, device, context, format);
  }

  get loadedChunkCount(): number {
    return this.chunks.size;
  }

  get currentViewProj(): Float32Array {
    return this.lastViewProj;
  }

  upsertChunkMesh(chunkIdx: number, vertices: Uint32Array, indices: Uint32Array): void {
    const existing = this.chunks.get(chunkIdx);
    if (existing) {
      existing.vbuf.destroy();
      existing.ibuf.destroy();
      existing.originBuf.destroy();
      this.chunks.delete(chunkIdx);
    }
    if (indices.length === 0 || vertices.length === 0) return;

    const GPUBufferUsage = (globalThis as GPUAny).GPUBufferUsage;
    const vbuf = this.device.createBuffer({
      size: Math.max(16, vertices.byteLength),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(vbuf, 0, vertices);

    const ibuf = this.device.createBuffer({
      size: Math.max(16, indices.byteLength),
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(ibuf, 0, indices);

    const cx = chunkIdx & 31;
    const cz = (chunkIdx >> 5) & 31;
    const cy = (chunkIdx >> 10) & 7;
    const originData = new Float32Array([cx * 16, cy * 16, cz * 16, 0]);
    const originBuf = this.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(originBuf, 0, originData);

    const bindGroup = this.device.createBindGroup({
      layout: this.chunkOriginLayout,
      entries: [{ binding: 0, resource: { buffer: originBuf } }],
    });

    this.chunks.set(chunkIdx, { vbuf, ibuf, indexCount: indices.length, originBuf, bindGroup });
  }

  private ensureDepthTexture(w: number, h: number): void {
    if (this.depthW === w && this.depthH === h && this.depthTex) return;
    if (this.depthTex) this.depthTex.destroy();
    const GPUTextureUsage = (globalThis as GPUAny).GPUTextureUsage;
    this.depthTex = this.device.createTexture({
      size: [w, h],
      format: "depth24plus",
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthW = w;
    this.depthH = h;
  }

  render(camera: CameraState, state: ServerStateFrame | null, timeSec: number): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ensureDepthTexture(w, h);

    // Day/night sky color & brightness from dayTick
    const dayFrac = state ? (state.dayTick % state.ticksPerDay) / state.ticksPerDay : 0.25;
    const sunElev = Math.sin(dayFrac * Math.PI * 2); // +1 noon, -1 midnight
    const dayFactor = Math.max(0, Math.min(1, (sunElev + 0.25) / 1.15));
    const skyR = 0.05 + dayFactor * 0.44;
    const skyG = 0.07 + dayFactor * 0.56;
    const skyB = 0.12 + dayFactor * 0.68;
    const skyBright = 0.16 + dayFactor * 0.84;

    const proj = perspectiveZO((72 * Math.PI) / 180, w / h, 0.1, 180);
    const dirX = Math.cos(camera.pitch) * Math.cos(camera.yaw);
    const dirY = Math.sin(camera.pitch);
    const dirZ = Math.cos(camera.pitch) * Math.sin(camera.yaw);
    const view = lookAtRH(
      camera.x,
      camera.y,
      camera.z,
      camera.x + dirX,
      camera.y + dirY,
      camera.z + dirZ,
    );
    const viewProj = multiplyMat4(proj, view);
    this.lastViewProj = viewProj;

    // Upload chunk frame uniforms
    const frameU = new Float32Array(32);
    frameU.set(viewProj, 0);
    frameU[16] = camera.x;
    frameU[17] = camera.y;
    frameU[18] = camera.z;
    frameU[19] = timeSec;
    frameU[20] = 0.85 + dayFactor * 0.15;
    frameU[21] = 0.88 + dayFactor * 0.10;
    frameU[22] = 0.96;
    frameU[23] = skyBright;
    frameU[24] = skyR;
    frameU[25] = skyG;
    frameU[26] = skyB;
    frameU[27] = 98.0;
    this.device.queue.writeBuffer(this.chunkFrameBuf, 0, frameU);

    // Upload world box uniforms
    const boxU = new Float32Array(20);
    boxU.set(viewProj, 0);
    boxU[16] = 0.25 + dayFactor * 0.75;
    boxU[17] = 0.25 + dayFactor * 0.72;
    boxU[18] = 0.28 + dayFactor * 0.68;
    boxU[19] = timeSec;
    this.device.queue.writeBuffer(this.worldBoxUniformBuf, 0, boxU);

    // Build instanced entity rigs & blood decals
    const worldBoxCount = state ? this.packWorldBoxes(state) : 0;
    if (worldBoxCount > 0) {
      this.device.queue.writeBuffer(
        this.worldBoxInstBuf,
        0,
        this.worldBoxData.subarray(0, worldBoxCount * FLOATS_PER_BOX),
      );
    }

    // Build first-person dual-hand viewmodel (camera-space projection)
    const handProj = perspectiveZO((62 * Math.PI) / 180, w / h, 0.05, 8);
    const handU = new Float32Array(20);
    handU.set(handProj, 0);
    handU[16] = 0.45 + dayFactor * 0.55;
    handU[17] = 0.42 + dayFactor * 0.55;
    handU[18] = 0.40 + dayFactor * 0.55;
    handU[19] = timeSec;
    this.device.queue.writeBuffer(this.handBoxUniformBuf, 0, handU);

    const handBoxCount = this.packFirstPersonHands(camera, state, timeSec);
    if (handBoxCount > 0) {
      this.device.queue.writeBuffer(
        this.handBoxInstBuf,
        0,
        this.handBoxData.subarray(0, handBoxCount * FLOATS_PER_BOX),
      );
    }

    const encoder = this.device.createCommandEncoder();
    const colorView = this.context.getCurrentTexture().createView();
    const depthView = this.depthTex.createView();

    // Pass 1: World Voxels + Instanced Entity Rigs + Blood Decals
    const worldPass = encoder.beginRenderPass({
      colorAttachments: [{
        view: colorView,
        clearValue: { r: skyR, g: skyG, b: skyB, a: 1 },
        loadOp: "clear",
        storeOp: "store",
      }],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1.0,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    });

    worldPass.setPipeline(this.chunkPipeline);
    worldPass.setBindGroup(0, this.chunkFrameBindGroup);
    for (const chunk of this.chunks.values()) {
      worldPass.setBindGroup(1, chunk.bindGroup);
      worldPass.setVertexBuffer(0, chunk.vbuf);
      worldPass.setIndexBuffer(chunk.ibuf, "uint32");
      worldPass.drawIndexed(chunk.indexCount);
    }

    if (worldBoxCount > 0) {
      worldPass.setPipeline(this.boxPipeline);
      worldPass.setBindGroup(0, this.worldBoxBindGroup);
      worldPass.setVertexBuffer(0, this.boxCubeVbuf);
      worldPass.setVertexBuffer(1, this.worldBoxInstBuf);
      worldPass.setIndexBuffer(this.boxCubeIbuf, "uint16");
      worldPass.drawIndexed(36, worldBoxCount);
    }
    worldPass.end();

    // Pass 2: First-Person Hands & Held Items (depth cleared so hands never clip terrain)
    if (handBoxCount > 0) {
      const handPass = encoder.beginRenderPass({
        colorAttachments: [{
          view: colorView,
          loadOp: "load",
          storeOp: "store",
        }],
        depthStencilAttachment: {
          view: depthView,
          depthClearValue: 1.0,
          depthLoadOp: "clear",
          depthStoreOp: "store",
        },
      });
      handPass.setPipeline(this.boxPipeline);
      handPass.setBindGroup(0, this.handBoxBindGroup);
      handPass.setVertexBuffer(0, this.boxCubeVbuf);
      handPass.setVertexBuffer(1, this.handBoxInstBuf);
      handPass.setIndexBuffer(this.boxCubeIbuf, "uint16");
      handPass.drawIndexed(36, handBoxCount);
      handPass.end();
    }

    this.device.queue.submit([encoder.finish()]);
  }

  private pushBox(
    buf: Float32Array,
    count: number,
    max: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    sx: number,
    sy: number,
    sz: number,
    pitch: number,
    r: number,
    g: number,
    b: number,
    emissive = 0,
  ): number {
    if (count >= max) return count;
    const o = count * FLOATS_PER_BOX;
    buf[o] = x;
    buf[o + 1] = y;
    buf[o + 2] = z;
    buf[o + 3] = yaw;
    buf[o + 4] = sx;
    buf[o + 5] = sy;
    buf[o + 6] = sz;
    buf[o + 7] = pitch;
    buf[o + 8] = r;
    buf[o + 9] = g;
    buf[o + 10] = b;
    buf[o + 11] = emissive;
    return count + 1;
  }

  private packWorldBoxes(state: ServerStateFrame): number {
    let n = 0;

    // Blood decals on top voxel faces
    for (const d of state.bloodDecals) {
      n = this.pushBox(
        this.worldBoxData,
        n,
        MAX_BOX_INSTANCES,
        d.x + 0.5,
        d.y + 1.02,
        d.z + 0.5,
        0,
        0.55,
        0.04,
        0.55,
        0,
        0.52,
        0.05,
        0.04,
      );
    }

    // Other entities' modular voxel rigs (skip viewer's own body in first-person)
    for (const rig of state.rigs) {
      if (rig.entityId === state.viewerEntityId) continue;
      n = this.packEntityRig(rig, n);
    }
    return n;
  }

  private packEntityRig(rig: RigInstance, n: number): number {
    const blood = ((rig.conditionTint16 >> 4) & 0xf) / 15;
    const wet = ((rig.conditionTint16 >> 12) & 0xf) / 15;
    const wetDark = 1 - wet * 0.25;
    const tint = (r: number, g: number, b: number): [number, number, number] => [
      Math.min(1, r * wetDark + blood * 0.35),
      g * wetDark * (1 - blood * 0.45),
      b * wetDark * (1 - blood * 0.45),
    ];

    const y = rig.y;
    const yaw = -rig.yaw + Math.PI * 0.5;
    const isDead = rig.state === ActorState.Dead;

    if (rig.species === Species.Human) {
      const [sr, sg, sb] = tint(0.76, 0.56, 0.42);
      const hasFur = rig.limbPalettes[1] > 0;
      const [tr, tg, tb] = hasFur ? tint(0.46, 0.31, 0.20) : tint(0.72, 0.52, 0.38);
      const [lr, lg, lb] = rig.limbPalettes[6] > 0 ? tint(0.38, 0.26, 0.17) : [sr, sg, sb];

      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const side = (dx: number, dz: number): [number, number] => [
        rig.x + dx * cosY - dz * sinY,
        rig.z + dx * sinY + dz * cosY,
      ];

      if (isDead) {
        // Collapsed human corpse lying flat on the ground
        const [hx, hz] = side(0, 0.56);
        const [lx, lz] = side(0, -0.58);
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.14, rig.z, yaw, 0.52, 0.26, 0.68, 0, tr * 0.85, tg * 0.8, tb * 0.8);
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, hx, y + 0.17, hz, yaw, 0.32, 0.30, 0.32, 0, sr * 0.85, sg * 0.8, sb * 0.8);
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, lx, y + 0.12, lz, yaw, 0.42, 0.20, 0.68, 0, lr * 0.85, lg * 0.8, lb * 0.8);
        return n;
      }

      // Legs
      const [llx, llz] = side(-0.14, 0);
      const [rlx, rlz] = side(0.14, 0);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, llx, y + 0.36, llz, yaw, 0.20, 0.72, 0.22, 0, lr, lg, lb);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rlx, y + 0.36, rlz, yaw, 0.20, 0.72, 0.22, 0, lr, lg, lb);
      // Torso
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 1.04, rig.z, yaw, 0.46, 0.64, 0.26, 0, tr, tg, tb);
      // Head
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 1.56, rig.z, yaw, 0.34, 0.34, 0.34, 0, sr, sg, sb);
      // Arms
      const [lax, laz] = side(-0.33, 0);
      const [rax, raz] = side(0.33, 0);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, lax, y + 1.02, laz, yaw, 0.16, 0.58, 0.18, 0, sr, sg, sb);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rax, y + 1.02, raz, yaw, 0.16, 0.58, 0.18, 0, sr, sg, sb);
      // Held main-hand spear/tool visual
      if (rig.sockets.mainHand > 0) {
        const [wx, wz] = side(0.36, -0.35);
        const isSpear = rig.sockets.mainHand === ItemTypeId.FlintSpear || rig.sockets.mainHand === ItemTypeId.WoodenSpear;
        const combatPitch = rig.state === ActorState.Combat ? 1.1 : 0.35;
        n = this.pushBox(
          this.worldBoxData,
          n,
          MAX_BOX_INSTANCES,
          wx,
          y + 1.05,
          wz,
          yaw,
          0.07,
          isSpear ? 1.55 : 0.24,
          0.07,
          isSpear ? combatPitch : 0,
          0.45,
          0.32,
          0.18,
        );
      }
      return n;
    }

    if (rig.species === Species.Mammoth) {
      const [mr, mg, mb] = tint(0.32, 0.21, 0.14);
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      if (isDead) {
        // Fallen mammoth carcass collapsed on its side
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.58, rig.z, yaw, 1.95, 1.05, 2.25, 0, mr * 0.8, mg * 0.78, mb * 0.78);
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x - sinY * 1.25, y + 0.32, rig.z + cosY * 1.25, yaw, 0.72, 0.14, 0.85, 0, 0.86, 0.82, 0.72);
        return n;
      }
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 1.45, rig.z, yaw, 1.45, 1.45, 2.15, 0, mr, mg, mb);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.55, rig.z, yaw, 1.15, 1.1, 1.65, 0, mr * 0.85, mg * 0.85, mb * 0.85);
      // Ivory tusks
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x - sinY * 1.25, y + 1.2, rig.z + cosY * 1.25, yaw, 0.72, 0.14, 0.85, 0.2, 0.90, 0.87, 0.78);
      return n;
    }

    if (rig.species === Species.Deer) {
      const [dr, dg, db] = tint(0.58, 0.42, 0.26);
      if (isDead) {
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.24, rig.z, yaw, 0.72, 0.42, 1.22, 0, dr * 0.8, dg * 0.78, db * 0.78);
        return n;
      }
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.78, rig.z, yaw, 0.52, 0.55, 1.15, 0, dr, dg, db);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.30, rig.z, yaw, 0.42, 0.60, 0.92, 0, dr * 0.8, dg * 0.8, db * 0.8);
      return n;
    }

    // Predators: Wolf, Hyena, CaveLion
    const [pr, pg, pb] =
      rig.species === Species.CaveLion ? tint(0.72, 0.57, 0.34) :
      rig.species === Species.Hyena ? tint(0.50, 0.42, 0.31) :
      tint(0.45, 0.46, 0.49);
    if (isDead) {
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.20, rig.z, yaw, 0.68, 0.36, 1.16, 0, pr * 0.8, pg * 0.78, pb * 0.78);
      return n;
    }
    n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.52, rig.z, yaw, 0.54, 0.52, 1.12, 0, pr, pg, pb);
    return n;
  }

  /**
   * Renders both first-person hands (Left = OffHand, Right = MainHand) + held items
   * in camera space (X right, Y up, -Z forward).
   */
  private packFirstPersonHands(camera: CameraState, state: ServerStateFrame | null, timeSec: number): number {
    let n = 0;
    const bobX = Math.sin(camera.walkPhase) * 0.022;
    const bobY = Math.abs(Math.cos(camera.walkPhase)) * 0.028;

    const rSwing = Math.sin(camera.swingRight * Math.PI);
    const lSwing = Math.sin(camera.swingLeft * Math.PI);

    const rightItem = state?.viewerSlots[5]?.typeId ?? 0; // MainHand = 5
    const leftItem = state?.viewerSlots[6]?.typeId ?? 0;  // OffHand = 6

    // Right forearm & hand
    const rx = 0.34 + bobX - rSwing * 0.14;
    const ry = -0.32 - bobY + rSwing * 0.10;
    const rz = -0.58 - rSwing * 0.18;
    n = this.pushBox(this.handBoxData, n, 64, rx, ry, rz, -0.18 + rSwing * 0.45, 0.11, 0.11, 0.42, 0.35 + rSwing * 0.65, 0.76, 0.56, 0.42);
    if (rightItem > 0) {
      n = this.packHeldItem(rightItem, rx - 0.03, ry + 0.07, rz - 0.24, -0.15 + rSwing * 0.4, 0.3 + rSwing * 0.7, timeSec, n);
    }

    // Left forearm & hand
    const lx = -0.34 + bobX + lSwing * 0.14;
    const ly = -0.32 - bobY + lSwing * 0.10;
    const lz = -0.58 - lSwing * 0.16;
    n = this.pushBox(this.handBoxData, n, 64, lx, ly, lz, 0.18 - lSwing * 0.45, 0.11, 0.11, 0.42, 0.35 + lSwing * 0.65, 0.76, 0.56, 0.42);
    if (leftItem > 0) {
      n = this.packHeldItem(leftItem, lx + 0.03, ly + 0.07, lz - 0.22, 0.15 - lSwing * 0.4, 0.3 + lSwing * 0.6, timeSec, n);
    }

    return n;
  }

  private packHeldItem(
    typeId: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    pitch: number,
    timeSec: number,
    n: number,
  ): number {
    if (typeId === ItemTypeId.FlintSpear || typeId === ItemTypeId.WoodenSpear || typeId === ItemTypeId.DiggingStick) {
      // Wooden shaft
      n = this.pushBox(this.handBoxData, n, 64, x, y + 0.08, z - 0.15, yaw, 0.04, 0.04, 1.05, pitch + 0.2, 0.48, 0.33, 0.18);
      if (typeId === ItemTypeId.FlintSpear) {
        // Knapped flint spearhead
        n = this.pushBox(this.handBoxData, n, 64, x, y + 0.22, z - 0.66, yaw, 0.07, 0.03, 0.20, pitch + 0.2, 0.32, 0.34, 0.39);
      }
      return n;
    }
    if (typeId === ItemTypeId.Torch) {
      const flicker = 0.85 + 0.15 * Math.sin(timeSec * 15.0);
      n = this.pushBox(this.handBoxData, n, 64, x, y + 0.08, z, yaw, 0.05, 0.36, 0.05, 0.1, 0.42, 0.27, 0.15);
      n = this.pushBox(this.handBoxData, n, 64, x, y + 0.29, z, yaw, 0.09, 0.12, 0.09, 0, 1.0 * flicker, 0.55 * flicker, 0.12, 0.95);
      return n;
    }
    if (typeId === ItemTypeId.AcheuleanBiface || typeId === ItemTypeId.FlintCore || typeId === ItemTypeId.Hammerstone) {
      return this.pushBox(this.handBoxData, n, 64, x, y + 0.02, z, yaw, 0.13, 0.08, 0.17, pitch, 0.38, 0.39, 0.43);
    }
    // Generic held food/organic item
    return this.pushBox(this.handBoxData, n, 64, x, y + 0.02, z, yaw, 0.14, 0.11, 0.14, pitch, 0.64, 0.42, 0.26);
  }
}
