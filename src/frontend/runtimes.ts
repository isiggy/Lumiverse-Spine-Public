/**
 * The Spine runtimes the stage draws with. Each Spine editor version has its
 * own skeleton format, so a model is read and drawn by the runtime for its
 * version: spine-webgl 4.1 and 4.3 from npm, or spine-ts 3.8 from vendor/.
 *
 * The stage is written against 4.1's API. The few skeleton calls that changed
 * in 4.3 go through the SpineRuntime methods below instead (setting up the
 * pose, updating world transforms with physics, walking the visible
 * attachments), and everything else 4.3 still has under the same names.
 *
 * For everything the stage uses, 3.8 has the same classes under the same names
 * (its WebGL ones under `spine.webgl`), so its namespace is flattened and typed
 * as 4.1's. Where the two differ, this module makes 3.8 behave like 4.1:
 * - atlases: 3.8's parser can't read a 4.x atlas (the `pma:` line breaks it),
 *   so every atlas is parsed by 4.1's and copied into 3.8's classes;
 * - atlas pages get 4.1's setTexture() (3.8 regions keep their own texture);
 * - RegionAttachment.computeWorldVertices takes the slot, as in 4.1, not the bone;
 * - blending: 3.8 blends alpha like color, see patchBlending38().
 */

import * as spine41 from '@esotericsoftware/spine-webgl';
import * as spine43 from 'spine-webgl-4.3';
import spine38Namespace from '../../vendor/spine-webgl-3.8.js';
import { type ModelRecord, type SpineRuntimeVersion, spineRuntimeFor } from '../shared/settings';

export type Spine = typeof spine41;

export interface SpineRuntime {
  version: SpineRuntimeVersion;
  spine: Spine;
  /** Parse an atlas. Its pages have no texture yet. */
  readAtlas(text: string): spine41.TextureAtlas;
  /**
   * The renderer always draws premultiplied colors (4.3), so a model whose
   * textures aren't premultiplied gets them premultiplied when they're
   * uploaded, instead of through `SkeletonRenderer.premultipliedAlpha`.
   */
  premultipliesTextures: boolean;
  /** A GL texture for an atlas page image. */
  createTexture(context: spine41.ManagedWebGLRenderingContext, image: ImageBitmap): spine41.GLTexture;
  /** Put the slots (attachments, colors, draw order) back to the setup pose. */
  setupSlots(skeleton: spine41.Skeleton): void;
  /** Pose the skeleton at the start of an animation, or in its setup pose without one, and compute world transforms. */
  poseAtStart(skeleton: spine41.Skeleton, animation: spine41.Animation | null): void;
  /** Advance time-based constraints (physics) by `delta` seconds and compute world transforms. */
  updateWorld(skeleton: spine41.Skeleton, delta: number): void;
  /**
   * Run `visit` with the world-space vertices (x, y pairs) and triangles of every
   * region and mesh attachment drawn at least `minAlpha` opaque, in draw order.
   * Returning true from `visit` stops the walk.
   */
  forEachVisibleTriangle(
    skeleton: spine41.Skeleton,
    minAlpha: number,
    visit: (vertices: ArrayLike<number>, triangles: ArrayLike<number>) => boolean | void,
  ): void;
}

/** 4.1's (and patched 3.8's) way through the visible attachments. */
function forEachVisibleTriangle41(
  spine: Spine,
  skeleton: spine41.Skeleton,
  minAlpha: number,
  visit: (vertices: ArrayLike<number>, triangles: ArrayLike<number>) => boolean | void,
): void {
  const vertices: number[] = [];
  for (const slot of skeleton.drawOrder) {
    if (!slot.bone.active) continue;
    const attachment = slot.getAttachment();
    if (!attachment) continue;
    let triangles: ArrayLike<number>;
    if (attachment instanceof spine.RegionAttachment) {
      if (skeleton.color.a * slot.color.a * attachment.color.a < minAlpha) continue;
      vertices.length = 8;
      attachment.computeWorldVertices(slot, vertices, 0, 2);
      triangles = spine.SkeletonRenderer.QUAD_TRIANGLES;
    } else if (attachment instanceof spine.MeshAttachment) {
      if (skeleton.color.a * slot.color.a * attachment.color.a < minAlpha) continue;
      vertices.length = attachment.worldVerticesLength;
      attachment.computeWorldVertices(slot, 0, attachment.worldVerticesLength, vertices, 0, 2);
      triangles = attachment.triangles;
    } else {
      continue;
    }
    if (visit(vertices, triangles) === true) return;
  }
}

/** The 4.1-shaped calls of a runtime whose skeleton API is 4.1's (4.1 itself, and 3.8 once patched). */
function skeletonApi41(spine: Spine) {
  return {
    premultipliesTextures: false,
    createTexture: (context: spine41.ManagedWebGLRenderingContext, image: ImageBitmap) =>
      new spine.GLTexture(context, image),
    setupSlots: (skeleton: spine41.Skeleton) => skeleton.setSlotsToSetupPose(),
    poseAtStart(skeleton: spine41.Skeleton, animation: spine41.Animation | null) {
      skeleton.setToSetupPose();
      animation?.apply(skeleton, 0, 0, false, [], 1, spine.MixBlend.setup, spine.MixDirection.mixIn);
      skeleton.updateWorldTransform();
    },
    updateWorld: (skeleton: spine41.Skeleton) => skeleton.updateWorldTransform(),
    forEachVisibleTriangle: (
      skeleton: spine41.Skeleton,
      minAlpha: number,
      visit: (vertices: ArrayLike<number>, triangles: ArrayLike<number>) => boolean | void,
    ) => forEachVisibleTriangle41(spine, skeleton, minAlpha, visit),
  };
}

// The canvas is transparent and composited over the app. Additive slots (glows)
// must not add alpha, or they'd darken the page behind them instead of
// brightening it: keep the destination's alpha by using ZERO for the source's.
(spine41.PolygonBatcher as unknown as { blendModesGL: Array<{ srcAlpha: number }> }).blendModesGL[
  spine41.BlendMode.Additive
]!.srcAlpha = 0; // GL_ZERO

const runtime41: SpineRuntime = {
  version: '4.1',
  spine: spine41,
  readAtlas: (text) => new spine41.TextureAtlas(text),
  ...skeletonApi41(spine41),
};

// The 3.8 runtime is untyped.
const ns38 = spine38Namespace as any;
const spine38 = { ...ns38, ...ns38.webgl } as Spine;

/**
 * 3.8 blends with glBlendFunc, so alpha gets the color's factors: a
 * non-premultiplied slot writes alpha², and additive slots add alpha. Use 4.1's
 * factors for alpha instead: ONE for the source (ZERO for additive, as above),
 * and the color's destination factor.
 */
function patchBlending38(): void {
  const batcher = ns38.webgl.PolygonBatcher.prototype;
  const blend = (gl: WebGLRenderingContext, src: number, dst: number) =>
    gl.blendFuncSeparate(src, dst, dst === gl.ONE ? gl.ZERO : gl.ONE, dst);
  const begin = batcher.begin;
  batcher.begin = function (this: any, shader: unknown) {
    begin.call(this, shader);
    blend(this.context.gl, this.srcBlend, this.dstBlend);
  };
  const setBlendMode = batcher.setBlendMode;
  batcher.setBlendMode = function (this: any, src: number, dst: number) {
    setBlendMode.call(this, src, dst);
    if (this.isDrawing) blend(this.context.gl, src, dst);
  };
}

function patchClasses38(): void {
  ns38.TextureAtlasPage.prototype.setTexture = function (this: any, texture: any) {
    this.texture = texture;
    texture.setFilters(this.minFilter, this.magFilter);
    texture.setWraps(this.uWrap, this.vWrap);
    for (const region of this.regions) region.texture = texture;
  };
  const computeWorldVertices = ns38.RegionAttachment.prototype.computeWorldVertices;
  ns38.RegionAttachment.prototype.computeWorldVertices = function (this: any, slotOrBone: any, ...rest: unknown[]) {
    const bone = slotOrBone instanceof ns38.Slot ? slotOrBone.bone : slotOrBone;
    return computeWorldVertices.call(this, bone, ...rest);
  };
}

patchBlending38();
patchClasses38();

/** A 4.1-parsed atlas as 3.8 atlas objects, with the fields 3.8's parser would set (plus `pma` and `regions`). */
function convertAtlas38(source: spine41.TextureAtlas): spine41.TextureAtlas {
  const atlas = new ns38.TextureAtlas('', () => null);
  for (const sourcePage of source.pages) {
    const page = new ns38.TextureAtlasPage();
    Object.assign(page, {
      name: sourcePage.name,
      minFilter: sourcePage.minFilter,
      magFilter: sourcePage.magFilter,
      uWrap: sourcePage.uWrap,
      vWrap: sourcePage.vWrap,
      width: sourcePage.width,
      height: sourcePage.height,
      pma: sourcePage.pma,
      regions: [],
      texture: null,
    });
    atlas.pages.push(page);
    for (const sourceRegion of sourcePage.regions) {
      const region = new ns38.TextureAtlasRegion();
      Object.assign(region, {
        name: sourceRegion.name,
        page,
        x: sourceRegion.x,
        y: sourceRegion.y,
        width: sourceRegion.width,
        height: sourceRegion.height,
        u: sourceRegion.u,
        v: sourceRegion.v,
        u2: sourceRegion.u2,
        v2: sourceRegion.v2,
        degrees: sourceRegion.degrees,
        rotate: sourceRegion.degrees === 90,
        offsetX: sourceRegion.offsetX,
        offsetY: sourceRegion.offsetY,
        originalWidth: sourceRegion.originalWidth,
        originalHeight: sourceRegion.originalHeight,
        index: sourceRegion.index,
        texture: null,
      });
      page.regions.push(region);
      atlas.regions.push(region);
    }
  }
  return atlas;
}

const runtime38: SpineRuntime = {
  version: '3.8',
  spine: spine38,
  readAtlas: (text) => convertAtlas38(new spine41.TextureAtlas(text)),
  ...skeletonApi41(spine38),
};

// ── 4.3 ──────────────────────────────────────────────────────────────────────
//
// 4.3 keeps each bone's and slot's state in poses (`slot.appliedPose` holds the
// attachment and color an animation and the constraints left), the draw order
// is an object with its own poses, the setup pose calls were renamed, world
// transforms take a physics mode, and the renderer always premultiplies.
// Constructors, AnimationState, the renderers and shaders match 4.1's.

/** 4.3's skeleton objects as the stage sees them (typed as 4.1's). */
const as43 = (skeleton: spine41.Skeleton) => skeleton as unknown as spine43.Skeleton;

const runtime43: SpineRuntime = {
  version: '4.3',
  spine: spine43 as unknown as Spine,
  readAtlas: (text) => new spine43.TextureAtlas(text) as unknown as spine41.TextureAtlas,
  premultipliesTextures: true,
  // The stage hands over premultiplied images when the model isn't, so the
  // texture never asks WebGL to premultiply (ImageBitmaps ignore that anyway).
  createTexture: (context, image) =>
    new spine43.GLTexture(context as unknown as spine43.ManagedWebGLRenderingContext, image, true) as unknown as spine41.GLTexture,
  setupSlots: (skeleton) => as43(skeleton).setupPoseSlots(),
  poseAtStart(skeleton, animation) {
    const target = as43(skeleton);
    target.setupPose();
    (animation as unknown as spine43.Animation | null)?.apply(
      target, 0, 0, false, [], 1, spine43.MixFrom.setup, false, false, false,
    );
    target.updateWorldTransform(spine43.Physics.reset);
  },
  updateWorld(skeleton, delta) {
    const target = as43(skeleton);
    target.update(delta);
    target.updateWorldTransform(spine43.Physics.update);
  },
  forEachVisibleTriangle(skeleton, minAlpha, visit) {
    const target = as43(skeleton);
    const vertices: number[] = [];
    for (const slot of target.drawOrder.appliedPose) {
      if (!slot.bone.active) continue;
      const pose = slot.appliedPose;
      const attachment = pose.attachment;
      if (!attachment) continue;
      let triangles: ArrayLike<number>;
      if (attachment instanceof spine43.RegionAttachment) {
        if (target.color.a * pose.color.a * attachment.color.a < minAlpha) continue;
        vertices.length = 8;
        attachment.computeWorldVertices(slot, attachment.getOffsets(pose), vertices, 0, 2);
        triangles = spine43.SkeletonRenderer.QUAD_TRIANGLES;
      } else if (attachment instanceof spine43.MeshAttachment) {
        if (target.color.a * pose.color.a * attachment.color.a < minAlpha) continue;
        vertices.length = attachment.worldVerticesLength;
        attachment.computeWorldVertices(target, slot, 0, attachment.worldVerticesLength, vertices, 0, 2);
        triangles = attachment.triangles;
      } else {
        continue;
      }
      if (visit(vertices, triangles) === true) return;
    }
  },
};

const RUNTIMES: Record<SpineRuntimeVersion, SpineRuntime> = { '4.3': runtime43, '4.1': runtime41, '3.8': runtime38 };

/** The runtime that plays a model's skeleton. */
export function runtimeFor(record: ModelRecord): SpineRuntime {
  const version = spineRuntimeFor(record.spineVersion);
  if (!version) throw new Error(`Spine ${record.spineVersion} skeletons aren't supported.`);
  return RUNTIMES[version];
}
