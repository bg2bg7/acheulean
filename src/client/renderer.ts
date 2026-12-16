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
  private readonly rigAnimState = new Map<number, { x: number; z: number; phase: number; speed: number }>();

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

    // Build instanced entity rigs, 1-voxel campfires & blood decals
    const worldBoxCount = state ? this.packWorldBoxes(state, timeSec) : 0;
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

  private packWorldBoxes(state: ServerStateFrame, timeSec: number): number {
    let n = 0;

    // 1. Detailed 1-voxel Minecraft-style campfires (stone ring, crossed logs, embers, flickering flames, sparks, smoke)
    for (const h of state.hearths) {
      const cx = h.x + 0.5;
      const by = h.y;
      const cz = h.z + 0.5;

      // Perimeter hearth stones (6 low cobblestones within 1x1 voxel)
      for (let i = 0; i < 6; i++) {
        const ang = (i * Math.PI) / 3 + 0.25;
        const sx = cx + Math.cos(ang) * 0.39;
        const sz = cz + Math.sin(ang) * 0.39;
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, sx, by + 0.08, sz, ang, 0.20, 0.16, 0.16, 0, 0.34, 0.33, 0.32);
      }

      // Crossed charred campfire logs (lower pair + upper perpendicular pair)
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, cx, by + 0.09, cz - 0.18, 0.08, 0.82, 0.14, 0.15, 0, 0.26, 0.16, 0.10);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, cx, by + 0.09, cz + 0.18, -0.06, 0.82, 0.14, 0.15, 0, 0.23, 0.14, 0.09);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, cx - 0.18, by + 0.20, cz, Math.PI * 0.5 + 0.07, 0.78, 0.13, 0.14, 0, 0.22, 0.13, 0.08);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, cx + 0.18, by + 0.20, cz, Math.PI * 0.5 - 0.08, 0.78, 0.13, 0.14, 0, 0.25, 0.15, 0.09);

      if (h.lit) {
        const flick1 = 0.5 + 0.5 * Math.sin(timeSec * 12.5 + cx * 1.7);
        const flick2 = 0.5 + 0.5 * Math.cos(timeSec * 17.0 + cz * 2.3);

        // Glowing ember bed at the center of the logs
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, cx, by + 0.13, cz, 0.3, 0.44, 0.11, 0.44, 0, 0.96, 0.28 + flick1 * 0.14, 0.05, 0.95);

        // Outer deep-orange flame tongue
        const swayX = Math.sin(timeSec * 9.5 + cx) * 0.05;
        const swayZ = Math.cos(timeSec * 8.2 + cz) * 0.05;
        n = this.pushBox(
          this.worldBoxData, n, MAX_BOX_INSTANCES,
          cx + swayX, by + 0.38 + flick1 * 0.07, cz + swayZ,
          timeSec * 1.4, 0.34, 0.46 + flick1 * 0.18, 0.34, swayX * 1.2,
          0.98, 0.36, 0.06, 1.0,
        );
        // Mid bright-amber flame
        n = this.pushBox(
          this.worldBoxData, n, MAX_BOX_INSTANCES,
          cx - swayZ * 0.8, by + 0.44 + flick2 * 0.08, cz + swayX * 0.8,
          -timeSec * 1.8 + 0.7, 0.24, 0.38 + flick2 * 0.16, 0.24, -swayZ,
          1.0, 0.64, 0.12, 1.0,
        );
        // Inner white-yellow hot core
        n = this.pushBox(
          this.worldBoxData, n, MAX_BOX_INSTANCES,
          cx, by + 0.34 + flick1 * 0.04, cz,
          timeSec * 2.2, 0.15, 0.26 + flick2 * 0.08, 0.15, 0,
          1.0, 0.92, 0.52, 1.0,
        );

        // 3 rising glowing sparks
        for (let s = 0; s < 3; s++) {
          const p = (timeSec * 0.55 + s * 0.333) % 1.0;
          const sy = by + 0.32 + p * 0.95;
          const rad = 0.14 * (1 - p * 0.4);
          const ang = timeSec * 2.4 + s * 2.1;
          const sz = 0.045 * (1 - p * 0.55);
          n = this.pushBox(
            this.worldBoxData, n, MAX_BOX_INSTANCES,
            cx + Math.cos(ang) * rad + state.windX * p * 0.22,
            sy,
            cz + Math.sin(ang) * rad + state.windZ * p * 0.22,
            ang, sz, sz, sz, 0,
            1.0, 0.72 - p * 0.35, 0.16, 1.0,
          );
        }

        // 3 drifting smoke puffs above the fire
        for (let k = 0; k < 3; k++) {
          const p = (timeSec * 0.24 + k * 0.333) % 1.0;
          const py = by + 0.82 + p * 1.65;
          const driftX = state.windX * p * 0.55 + Math.sin(timeSec * 1.5 + k * 2.0) * 0.08;
          const driftZ = state.windZ * p * 0.55 + Math.cos(timeSec * 1.3 + k * 2.0) * 0.08;
          const size = 0.14 + p * 0.18;
          const shade = 0.24 + p * 0.12;
          n = this.pushBox(
            this.worldBoxData, n, MAX_BOX_INSTANCES,
            cx + driftX, py, cz + driftZ,
            p * 1.2 + k, size, size * 0.72, size, 0,
            shade, shade, shade * 1.04, 0,
          );
        }
      } else {
        // Cold ash bed
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, cx, by + 0.10, cz, 0.3, 0.42, 0.08, 0.42, 0, 0.22, 0.21, 0.20, 0);
      }
    }

    // 2. Blood decals on top voxel faces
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

    // 3. Other entities' modular voxel rigs (skip viewer's own body in first-person)
    for (const rig of state.rigs) {
      if (rig.entityId === state.viewerEntityId) continue;
      n = this.packEntityRig(rig, timeSec, n);
    }
    return n;
  }

  private packEntityRig(rig: RigInstance, timeSec: number, n: number): number {
    // Update client-side walk phase & smoothed speed from XZ displacement
    let anim = this.rigAnimState.get(rig.entityId);
    if (!anim) {
      anim = { x: rig.x, z: rig.z, phase: rig.entityId * 1.3, speed: 0 };
      this.rigAnimState.set(rig.entityId, anim);
    } else {
      const moved = Math.hypot(rig.x - anim.x, rig.z - anim.z);
      anim.x = rig.x;
      anim.z = rig.z;
      const instSpeed = Math.min(1.0, moved * 6.5);
      anim.speed = anim.speed * 0.82 + instSpeed * 0.18;
      if (moved > 0.001) {
        anim.phase += moved * 3.8;
      }
    }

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
    const stride = isDead ? 0 : Math.sin(anim.phase) * Math.min(1, anim.speed * 1.4);
    const bob = isDead ? 0 : Math.abs(Math.sin(anim.phase)) * 0.055 * Math.min(1, anim.speed * 1.4);
    const idleBreath = isDead ? 0 : Math.sin(timeSec * 2.4 + rig.entityId * 1.7) * 0.015;

    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const side = (dx: number, dz: number): [number, number] => [
      rig.x + dx * cosY - dz * sinY,
      rig.z + dx * sinY + dz * cosY,
    ];

    // Ground contact shadow beneath every living entity
    if (!isDead) {
      const shadowR = rig.species === Species.Mammoth ? 1.55 : rig.species === Species.Human ? 0.55 : 0.72;
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.02, rig.z, yaw, shadowR, 0.02, shadowR * 1.15, 0, 0.06, 0.06, 0.06);
    }

    if (rig.species === Species.Human) {
      const [sr, sg, sb] = tint(0.76, 0.56, 0.42);
      const hasFur = rig.limbPalettes[1] > 0;
      const [tr, tg, tb] = hasFur ? tint(0.46, 0.31, 0.20) : tint(0.72, 0.52, 0.38);
      const [lr, lg, lb] = rig.limbPalettes[6] > 0 ? tint(0.38, 0.26, 0.17) : [sr, sg, sb];

      if (isDead) {
        const [hx, hz] = side(0, 0.56);
        const [lx, lz] = side(0, -0.58);
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.14, rig.z, yaw, 0.52, 0.26, 0.68, 0, tr * 0.85, tg * 0.8, tb * 0.8);
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, hx, y + 0.17, hz, yaw, 0.32, 0.30, 0.32, 0, sr * 0.85, sg * 0.8, sb * 0.8);
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, lx, y + 0.12, lz, yaw, 0.42, 0.20, 0.68, 0, lr * 0.85, lg * 0.8, lb * 0.8);
        return n;
      }

      const legSwing = stride * 0.62;
      const armSwing = -stride * 0.52;
      const combatThrust = rig.state === ActorState.Combat ? Math.sin(timeSec * 10.0 + rig.entityId) * 0.45 : 0;
      const crouchY = rig.state === ActorState.Stalk ? -0.10 : 0;

      // Articulated legs (pivoting around hip y + 0.72)
      const [llx, llz] = side(-0.14, Math.sin(legSwing) * 0.24);
      const [rlx, rlz] = side(0.14, Math.sin(-legSwing) * 0.24);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, llx, y + 0.36 + crouchY * 0.5, llz, yaw, 0.20, 0.72, 0.22, legSwing, lr, lg, lb);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rlx, y + 0.36 + crouchY * 0.5, rlz, yaw, 0.20, 0.72, 0.22, -legSwing, lr, lg, lb);
      // Torso
      const torsoY = y + 1.04 + bob + idleBreath + crouchY;
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, torsoY, rig.z, yaw, 0.46, 0.64, 0.26, crouchY * -1.4, tr, tg, tb);
      // Head + hair cap
      const headY = y + 1.56 + bob + idleBreath * 1.2 + crouchY;
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, headY, rig.z, yaw, 0.34, 0.34, 0.34, 0, sr, sg, sb);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, headY + 0.14, rig.z, yaw, 0.36, 0.11, 0.36, 0, 0.16, 0.11, 0.08);
      // Articulated arms
      const leftArmPitch = -armSwing;
      const rightArmPitch = rig.state === ActorState.Combat ? 0.85 + combatThrust : armSwing;
      const [lax, laz] = side(-0.33, Math.sin(leftArmPitch) * 0.18);
      const [rax, raz] = side(0.33, Math.sin(rightArmPitch) * 0.18);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, lax, torsoY - 0.02, laz, yaw, 0.16, 0.58, 0.18, leftArmPitch, sr, sg, sb);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rax, torsoY - 0.02, raz, yaw, 0.16, 0.58, 0.18, rightArmPitch, sr, sg, sb);

      // Held main-hand spear/tool visual
      if (rig.sockets.mainHand > 0) {
        const isSpear = rig.sockets.mainHand === ItemTypeId.FlintSpear || rig.sockets.mainHand === ItemTypeId.WoodenSpear;
        const thrustForward = rig.state === ActorState.Combat ? 0.38 + combatThrust * 0.28 : 0.24 + Math.sin(rightArmPitch) * 0.18;
        const [wx, wz] = side(0.36, thrustForward);
        const weaponPitch = isSpear ? (rig.state === ActorState.Combat ? 1.22 + combatThrust * 0.25 : 0.38 + rightArmPitch * 0.4) : rightArmPitch;
        n = this.pushBox(
          this.worldBoxData, n, MAX_BOX_INSTANCES,
          wx, torsoY + 0.03, wz,
          yaw, 0.07, isSpear ? 1.55 : 0.24, 0.07, weaponPitch,
          0.45, 0.32, 0.18,
        );
      }
      return n;
    }

    if (rig.species === Species.Mammoth) {
      const [mr, mg, mb] = tint(0.32, 0.21, 0.14);
      if (isDead) {
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.58, rig.z, yaw, 1.95, 1.05, 2.25, 0, mr * 0.8, mg * 0.78, mb * 0.78);
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x - sinY * 1.25, y + 0.32, rig.z + cosY * 1.25, yaw, 0.72, 0.14, 0.85, 0, 0.86, 0.82, 0.72);
        return n;
      }

      const legSwing = stride * 0.42;
      // 4 articulated pillar legs
      const [flx, flz] = side(-0.46, 0.65 + Math.sin(legSwing) * 0.22);
      const [frx, frz] = side(0.46, 0.65 + Math.sin(-legSwing) * 0.22);
      const [blx, blz] = side(-0.46, -0.65 + Math.sin(-legSwing) * 0.22);
      const [brx, brz] = side(0.46, -0.65 + Math.sin(legSwing) * 0.22);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, flx, y + 0.55, flz, yaw, 0.38, 1.12, 0.40, legSwing, mr * 0.82, mg * 0.82, mb * 0.82);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, frx, y + 0.55, frz, yaw, 0.38, 1.12, 0.40, -legSwing, mr * 0.82, mg * 0.82, mb * 0.82);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, blx, y + 0.55, blz, yaw, 0.38, 1.12, 0.40, -legSwing, mr * 0.82, mg * 0.82, mb * 0.82);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, brx, y + 0.55, brz, yaw, 0.38, 1.12, 0.40, legSwing, mr * 0.82, mg * 0.82, mb * 0.82);

      // Shaggy torso + high shoulder hump
      const bodyY = y + 1.50 + bob * 1.1 + idleBreath;
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, bodyY, rig.z, yaw, 1.42, 1.28, 2.05, 0, mr, mg, mb);
      // Domed woolly head
      const [hx, hz] = side(0, 1.12);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, hx, bodyY + 0.28, hz, yaw, 0.96, 1.05, 0.92, 0, mr * 1.06, mg * 1.04, mb * 1.02);
      // Swaying trunk
      const trunkSway = Math.sin(timeSec * 2.2 + rig.entityId) * 0.22 + (rig.state === ActorState.Combat ? 0.55 : 0);
      const [tx, tz] = side(0, 1.62);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, tx, bodyY - 0.26, tz, yaw, 0.26, 1.15, 0.26, -0.25 + trunkSway, mr * 0.92, mg * 0.90, mb * 0.88);
      // Twin ivory tusks
      const [ltX, ltZ] = side(-0.34, 1.68);
      const [rtX, rtZ] = side(0.34, 1.68);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, ltX, bodyY - 0.16, ltZ, yaw - 0.14, 0.14, 0.15, 1.05, -0.35, 0.92, 0.89, 0.80);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rtX, bodyY - 0.16, rtZ, yaw + 0.14, 0.14, 0.15, 1.05, -0.35, 0.92, 0.89, 0.80);
      return n;
    }

    if (rig.species === Species.Deer) {
      const [dr, dg, db] = tint(0.58, 0.42, 0.26);
      if (isDead) {
        n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, y + 0.24, rig.z, yaw, 0.72, 0.42, 1.22, 0, dr * 0.8, dg * 0.78, db * 0.78);
        return n;
      }

      const legSwing = stride * 0.65;
      // 4 slender articulated legs
      const [flx, flz] = side(-0.18, 0.42 + Math.sin(legSwing) * 0.18);
      const [frx, frz] = side(0.18, 0.42 + Math.sin(-legSwing) * 0.18);
      const [blx, blz] = side(-0.18, -0.42 + Math.sin(-legSwing) * 0.18);
      const [brx, brz] = side(0.18, -0.42 + Math.sin(legSwing) * 0.18);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, flx, y + 0.34, flz, yaw, 0.12, 0.68, 0.12, legSwing, dr * 0.8, dg * 0.8, db * 0.8);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, frx, y + 0.34, frz, yaw, 0.12, 0.68, 0.12, -legSwing, dr * 0.8, dg * 0.8, db * 0.8);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, blx, y + 0.34, blz, yaw, 0.12, 0.68, 0.12, -legSwing, dr * 0.8, dg * 0.8, db * 0.8);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, brx, y + 0.34, brz, yaw, 0.12, 0.68, 0.12, legSwing, dr * 0.8, dg * 0.8, db * 0.8);
      // Body + neck/head + antlers
      const bodyY = y + 0.82 + bob + idleBreath;
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, bodyY, rig.z, yaw, 0.48, 0.46, 1.12, 0, dr, dg, db);
      const [nx, nz] = side(0, 0.58);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, nx, bodyY + 0.36, nz, yaw, 0.24, 0.42, 0.34, 0.15, dr * 1.05, dg * 1.05, db * 1.05);
      const [ax, az] = side(0, 0.56);
      n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, ax, bodyY + 0.68, az, yaw, 0.54, 0.22, 0.08, 0, 0.72, 0.64, 0.50);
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

    const legSwing = stride * 0.62;
    const [flx, flz] = side(-0.18, 0.36 + Math.sin(legSwing) * 0.16);
    const [frx, frz] = side(0.18, 0.36 + Math.sin(-legSwing) * 0.16);
    const [blx, blz] = side(-0.18, -0.36 + Math.sin(-legSwing) * 0.16);
    const [brx, brz] = side(0.18, -0.36 + Math.sin(legSwing) * 0.16);
    n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, flx, y + 0.24, flz, yaw, 0.13, 0.48, 0.13, legSwing, pr * 0.82, pg * 0.82, pb * 0.82);
    n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, frx, y + 0.24, frz, yaw, 0.13, 0.48, 0.13, -legSwing, pr * 0.82, pg * 0.82, pb * 0.82);
    n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, blx, y + 0.24, blz, yaw, 0.13, 0.48, 0.13, -legSwing, pr * 0.82, pg * 0.82, pb * 0.82);
    n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, brx, y + 0.24, brz, yaw, 0.13, 0.48, 0.13, legSwing, pr * 0.82, pg * 0.82, pb * 0.82);
    // Body + snout + wagging tail
    const bodyY = y + 0.56 + bob + idleBreath;
    n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, rig.x, bodyY, rig.z, yaw, 0.48, 0.42, 0.96, 0, pr, pg, pb);
    const [hx, hz] = side(0, 0.62);
    n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, hx, bodyY + 0.10, hz, yaw, 0.34, 0.30, 0.42, 0, pr * 1.06, pg * 1.05, pb * 1.04);
    const tailWag = Math.sin(timeSec * 5.0 + rig.entityId) * 0.25;
    const [tx, tz] = side(tailWag * 0.2, -0.62);
    n = this.pushBox(this.worldBoxData, n, MAX_BOX_INSTANCES, tx, bodyY + 0.08, tz, yaw + tailWag, 0.10, 0.12, 0.44, -0.35, pr * 0.78, pg * 0.78, pb * 0.78);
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
