import type { Point } from '@inkleaf/core';
import type { SurfaceTargetKind } from '../surface-host';
import type { GesturePointer } from './gesture-recognizer';
import type { PointerKind } from './pointer-sample';
import { hasBarrelButton, hasEraserEnd, POINTER_BUTTONS } from './pointer-sample';
import type { DrawToolId, ToolId } from './tool-id';
import { isInkTool } from './tool-id';

/**
 * What a finger does. A device on which a pen has ever been seen uses
 * `pen-draws-touch-navigates`; until then fingers draw. The user can switch.
 */
export type InputMode = 'pen-draws-touch-navigates' | 'touch-draws';

/** A pen tap moves less than this, in surface pixels; so does a mouse click on paper. */
export const TAP_MAX_DISTANCE_PX = 6;
/** A pen or finger tap lasts less than this. */
export const TAP_MAX_DURATION_MS = 300;
/** A touch does nothing until it has moved this far, in surface pixels. */
export const TOUCH_SLOP_PX = 10;
/** A touch whose contact is larger than this, in surface pixels, is a palm. */
export const PALM_CONTACT_SIZE_PX = 40;
/** Touches that land within this long of the pen's last sign of life are palms. */
export const PEN_PALM_GUARD_MS = 500;
/** A one-finger stroke younger than this gives way to a second finger… */
export const SECOND_FINGER_MAX_STROKE_AGE_MS = 150;
/** …and so does one shorter than this, in surface pixels. */
export const SECOND_FINGER_MAX_STROKE_LENGTH_PX = 20;
/** A stroke interrupted by `pointercancel` is kept if it is longer than this, in surface pixels. */
export const CANCELLED_STROKE_MIN_LENGTH_PX = 4;

/** At most this many touches steer a navigation gesture; further fingers are ignored. */
const MAX_GESTURE_POINTERS = 2;

/** The situation a `pointerdown` is judged in. Read once, when the pointer lands. */
export interface ArbiterContext {
  /** The selected tool. */
  readonly tool: ToolId;
  readonly inputMode: InputMode;
  /** What a pen draws with while the `text` tool is selected: the last-used pen preset's tool. */
  readonly lastDrawTool: DrawToolId;
  /** True while the space bar is held outside a text field: the mouse pans. */
  readonly isSpaceHeld: boolean;
}

/** A pointer made contact: `pointerdown`. */
export interface PointerDownFact {
  readonly type: 'down';
  readonly pointerId: number;
  readonly pointerType: PointerKind;
  readonly timeMs: number;
  readonly surfacePoint: Point;
  /** `PointerEvent.buttons`. Hardware buttons are read here and nowhere else. */
  readonly buttons: number;
  /** The larger of the contact's width and height, in surface pixels. */
  readonly contactSizePx: number;
  /** What the host says is under the pointer. */
  readonly targetKind: SurfaceTargetKind;
}

/** A pointer in contact moved: `pointermove` with a button down. */
export interface PointerMoveFact {
  readonly type: 'move';
  readonly pointerId: number;
  readonly timeMs: number;
  readonly surfacePoint: Point;
  readonly contactSizePx: number;
}

/** A pointer lifted: `pointerup`. */
export interface PointerUpFact {
  readonly type: 'up';
  readonly pointerId: number;
  readonly timeMs: number;
  readonly surfacePoint: Point;
}

/** The platform took a pointer away: `pointercancel` or lost capture. */
export interface PointerCancelFact {
  readonly type: 'cancel';
  readonly pointerId: number;
  readonly timeMs: number;
}

/** A pointer is in range without touching: `pointermove` with no button, or `pointerenter`. */
export interface PointerHoverFact {
  readonly type: 'hover';
  readonly pointerId: number;
  readonly pointerType: PointerKind;
  readonly timeMs: number;
}

/** A hovering pointer went out of range: `pointerleave`. */
export interface PointerLeaveFact {
  readonly type: 'leave';
  readonly pointerId: number;
  readonly pointerType: PointerKind;
  readonly timeMs: number;
}

/**
 * Something that happened to a pointer, as the arbiter is told about it. Times are in
 * milliseconds.
 */
export type PointerFact =
  | PointerDownFact
  | PointerMoveFact
  | PointerUpFact
  | PointerCancelFact
  | PointerHoverFact
  | PointerLeaveFact;

/** Why a pointer drives the tool it drives. */
export type StrokeReason =
  /** The selected tool. */
  | 'selected-tool'
  /** The eraser end of the pen: the eraser, whatever is selected. */
  | 'eraser-end'
  /** The pen's barrel button or the secondary mouse button: the lasso. */
  | 'barrel-button'
  /** The middle mouse button, or space held: pan. */
  | 'pan-modifier'
  /** A pen while the `text` tool is selected draws with the last-used pen preset. */
  | 'text-tool-pen'
  /** A mouse dragging empty paper with the `text` tool pans. */
  | 'text-tool-drag';

/** Why work in progress is thrown away. */
export type CancelReason =
  /** A pen landed or came into range: every touch is a resting hand. */
  | 'pen-arrived'
  /** The touch's contact grew past {@link PALM_CONTACT_SIZE_PX}. */
  | 'large-contact'
  /** A second finger turned a young one-finger stroke into a pinch. */
  | 'second-finger'
  /** The platform cancelled the pointer. */
  | 'pointer-cancel'
  /** The pointer lifted where it landed: it was a tap, not a stroke. */
  | 'tap'
  /** {@link PointerArbiter.reset} was called. */
  | 'reset';

/** Why a pointer gets nothing. */
export type IgnoreReason =
  /** A touch while a pen is down, hovering or only just lifted. */
  | 'palm'
  /** A touch with a contact larger than {@link PALM_CONTACT_SIZE_PX}. */
  | 'large-contact'
  /** Another pointer already has the surface. */
  | 'busy'
  /** Its stroke or gesture was cancelled; it stays dead until it lifts. */
  | 'cancelled';

/**
 * What the caller must do about a fact. Decisions are transitions; between them a pointer keeps
 * its route (see {@link PointerArbiter.routeOf}) and its moves go to whatever that route names.
 */
export type ArbiterDecision =
  /**
   * The pointer now drives `tool` until it lifts: capture it, prevent its default, and call the
   * tool's `onPointerDown`. With `replaysFromDown` the pointer landed earlier and was held
   * back; feed the tool every event since its `pointerdown`, so the stroke starts where the
   * pointer did.
   */
  | {
      readonly type: 'start-stroke';
      readonly pointerId: number;
      readonly tool: ToolId;
      readonly reason: StrokeReason;
      readonly replaysFromDown: boolean;
    }
  /**
   * The stroke is complete: commit it. After `cause: 'cancel'` there is no `pointerup`; the
   * stroke ends at its last sample.
   */
  | { readonly type: 'end-stroke'; readonly pointerId: number; readonly cause: 'up' | 'cancel' }
  /** Discard the stroke and everything it previewed: call the tool's `onCancel`. */
  | { readonly type: 'cancel-stroke'; readonly pointerId: number; readonly reason: CancelReason }
  /**
   * A navigation gesture begins with these touches at these positions: capture them and
   * remember the viewport, so that a cancelled gesture can be reverted.
   */
  | { readonly type: 'start-gesture'; readonly pointers: readonly GesturePointer[] }
  /** A touch joined or left the gesture; these are the touches that steer it from here. */
  | { readonly type: 'change-gesture'; readonly pointers: readonly GesturePointer[] }
  /** The last touch lifted: the viewport stays where the gesture took it. */
  | { readonly type: 'end-gesture' }
  /** Abandon the gesture and restore the viewport it began with. */
  | { readonly type: 'cancel-gesture'; readonly reason: CancelReason }
  /**
   * Hold the pointer back: its meaning depends on what it does next. Buffer its events for a
   * possible replay. With `shouldCapture` (a mouse) capture it and prevent its default now;
   * without (a touch) leave it alone, so that a tap can still be handled natively.
   */
  | { readonly type: 'defer'; readonly pointerId: number; readonly shouldCapture: boolean }
  /** The pointer belongs to the DOM: leave it completely alone. */
  | { readonly type: 'native'; readonly pointerId: number }
  /** The pointer does nothing until it lifts. Prevent its default so the page does not react. */
  | { readonly type: 'ignore'; readonly pointerId: number; readonly reason: IgnoreReason }
  /** Empty paper was tapped with the `text` tool: call `SurfaceHost.onPaperTap`. */
  | { readonly type: 'paper-tap'; readonly pointerId: number; readonly surfacePoint: Point }
  /**
   * A captured pen tapped a text block or a control: deliver a click to the DOM element at
   * `surfacePoint`, so a pen can place a caret, tick a checkbox or follow a link.
   */
  | { readonly type: 'click'; readonly pointerId: number; readonly surfacePoint: Point };

/** Who currently has a pointer that is in contact. */
export type PointerRoute =
  | { readonly kind: 'stroke'; readonly tool: ToolId; readonly reason: StrokeReason }
  | { readonly kind: 'gesture' }
  | { readonly kind: 'tentative' }
  | { readonly kind: 'native' }
  | { readonly kind: 'ignored'; readonly reason: IgnoreReason };

interface TrackedPointer {
  readonly pointerId: number;
  readonly pointerType: PointerKind;
  readonly downTimeMs: number;
  readonly downPoint: Point;
  readonly targetKind: SurfaceTargetKind;
  readonly context: ArbiterContext;
  lastPoint: Point;
  pathLengthPx: number;
  /** Farthest the pointer has been from where it landed. */
  reachPx: number;
  route: PointerRoute;
  /** A touch that shared the surface with another undecided touch is never a tap. */
  hadCompany: boolean;
  /** A pen stroke that becomes a click if the pen lifts where it landed. */
  isClickCandidate: boolean;
}

/**
 * Decides who gets each pointer — an ink tool, a navigation gesture, native text handling, or
 * nobody — from the pointer type, the selected tool, the input mode and what is under the
 * pointer (ink engine design §3).
 *
 * It is a deterministic state machine with no DOM, timers or clock of its own: time arrives in
 * the facts. The decision for a pointer is taken when it lands, or — for touches, which are
 * tentative, and for a mouse on empty paper with the `text` tool — once it has shown what it
 * is doing, and then holds until the pointer lifts.
 *
 * At most one pointer drives a tool at a time, and at most one navigation gesture exists.
 */
export class PointerArbiter {
  private readonly pointers = new Map<number, TrackedPointer>();
  private readonly penContactIds = new Set<number>();
  private readonly penHoverIds = new Set<number>();
  private penLastSeenMs: number | null = null;
  private strokePointerId: number | null = null;
  private gesturePointerIds: number[] = [];

  /** True while a pen is touching or hovering over the surface. */
  get isPenInRange(): boolean {
    return this.penContactIds.size > 0 || this.penHoverIds.size > 0;
  }

  /** The current route of a pointer in contact, or `null` if the pointer is not down. */
  routeOf(pointerId: number): PointerRoute | null {
    return this.pointers.get(pointerId)?.route ?? null;
  }

  /**
   * Feeds one fact and returns what to do about it, in order. `context` matters only for
   * `down` facts: a pointer keeps the context it landed in.
   */
  handle(fact: PointerFact, context: ArbiterContext): ArbiterDecision[] {
    switch (fact.type) {
      case 'down':
        return this.handleDown(fact, context);
      case 'move':
        return this.handleMove(fact);
      case 'up':
        return this.handleUp(fact);
      case 'cancel':
        return this.handleCancel(fact);
      case 'hover':
        return this.handleHover(fact);
      case 'leave':
        return this.handleLeave(fact);
    }
  }

  /**
   * Abandons everything in progress and forgets every pointer and pen: for when the surface
   * loses the pointers without being told, as on window blur.
   */
  reset(): ArbiterDecision[] {
    const decisions: ArbiterDecision[] = [];
    if (this.strokePointerId !== null) {
      decisions.push({ type: 'cancel-stroke', pointerId: this.strokePointerId, reason: 'reset' });
    }
    if (this.gesturePointerIds.length > 0) {
      decisions.push({ type: 'cancel-gesture', reason: 'reset' });
    }
    this.pointers.clear();
    this.penContactIds.clear();
    this.penHoverIds.clear();
    this.penLastSeenMs = null;
    this.strokePointerId = null;
    this.gesturePointerIds = [];
    return decisions;
  }

  private handleDown(fact: PointerDownFact, context: ArbiterContext): ArbiterDecision[] {
    const decisions: ArbiterDecision[] = [];
    if (this.pointers.has(fact.pointerId)) {
      // A pointer cannot land twice: its lift was lost, so wind up what it was doing first.
      decisions.push(
        ...this.handleCancel({ type: 'cancel', pointerId: fact.pointerId, timeMs: fact.timeMs }),
      );
    }
    const pointer: TrackedPointer = {
      pointerId: fact.pointerId,
      pointerType: fact.pointerType,
      downTimeMs: fact.timeMs,
      downPoint: fact.surfacePoint,
      targetKind: fact.targetKind,
      context,
      lastPoint: fact.surfacePoint,
      pathLengthPx: 0,
      reachPx: 0,
      route: { kind: 'tentative' },
      hadCompany: false,
      isClickCandidate: false,
    };
    this.pointers.set(fact.pointerId, pointer);

    switch (fact.pointerType) {
      case 'pen':
        decisions.push(...this.landPen(pointer, fact));
        break;
      case 'mouse':
        decisions.push(...this.landMouse(pointer, fact));
        break;
      case 'touch':
        decisions.push(...this.landTouch(pointer, fact));
        break;
    }
    return decisions;
  }

  private landPen(pointer: TrackedPointer, fact: PointerDownFact): ArbiterDecision[] {
    this.penContactIds.add(pointer.pointerId);
    this.penLastSeenMs = fact.timeMs;
    const decisions = this.rejectTouches();
    if (this.strokePointerId !== null) {
      decisions.push(this.ignore(pointer, 'busy'));
      return decisions;
    }
    const context = pointer.context;
    if (hasEraserEnd(fact.buttons)) {
      decisions.push(this.startStroke(pointer, 'eraser', 'eraser-end', false));
    } else if (hasBarrelButton(fact.buttons)) {
      decisions.push(this.startStroke(pointer, 'lasso', 'barrel-button', false));
    } else if (context.tool === 'text') {
      // Ink starts at once, for latency; if the pen lifts where it landed on a text block or
      // a control, the stroke is withdrawn and the tap is delivered as a click instead. On
      // empty paper a tap stays a dot: there is nothing to click, and handwriting needs dots.
      pointer.isClickCandidate = pointer.targetKind !== 'paper';
      decisions.push(this.startStroke(pointer, context.lastDrawTool, 'text-tool-pen', false));
    } else {
      decisions.push(this.startStroke(pointer, context.tool, 'selected-tool', false));
    }
    return decisions;
  }

  private landMouse(pointer: TrackedPointer, fact: PointerDownFact): ArbiterDecision[] {
    const context = pointer.context;
    const isPrimary = (fact.buttons & POINTER_BUTTONS.PRIMARY) !== 0;
    const isMiddle = (fact.buttons & POINTER_BUTTONS.MIDDLE) !== 0;
    const isSecondary = (fact.buttons & POINTER_BUTTONS.SECONDARY) !== 0;

    if (isMiddle || (isPrimary && context.isSpaceHeld)) {
      return [this.startStrokeIfFree(pointer, 'pan', 'pan-modifier', false)];
    }
    if (isPrimary) {
      if (context.tool !== 'text') {
        return [this.startStrokeIfFree(pointer, context.tool, 'selected-tool', false)];
      }
      if (pointer.targetKind !== 'paper') {
        return [this.leaveToDom(pointer)];
      }
      // A click creates a text block, a drag pans: which it is shows once the mouse moves.
      return [{ type: 'defer', pointerId: pointer.pointerId, shouldCapture: true }];
    }
    if (isSecondary && isInkTool(context.tool)) {
      return [this.startStrokeIfFree(pointer, 'lasso', 'barrel-button', false)];
    }
    return [this.leaveToDom(pointer)];
  }

  private landTouch(pointer: TrackedPointer, fact: PointerDownFact): ArbiterDecision[] {
    if (this.isPenNear(fact.timeMs)) {
      return [this.ignore(pointer, 'palm')];
    }
    if (fact.contactSizePx > PALM_CONTACT_SIZE_PX) {
      return [this.ignore(pointer, 'large-contact')];
    }
    if (this.strokePointerId !== null) {
      const owner = this.pointers.get(this.strokePointerId);
      const yieldsToPinch =
        owner !== undefined &&
        owner.pointerType === 'touch' &&
        (fact.timeMs - owner.downTimeMs < SECOND_FINGER_MAX_STROKE_AGE_MS ||
          owner.pathLengthPx < SECOND_FINGER_MAX_STROKE_LENGTH_PX);
      if (owner === undefined || !yieldsToPinch) {
        return [this.ignore(pointer, 'busy')];
      }
      this.strokePointerId = null;
      return [
        { type: 'cancel-stroke', pointerId: owner.pointerId, reason: 'second-finger' },
        this.startGesture([owner, pointer]),
      ];
    }
    if (this.gesturePointerIds.length > 0) {
      if (this.gesturePointerIds.length >= MAX_GESTURE_POINTERS) {
        return [this.ignore(pointer, 'busy')];
      }
      // The gesture is already live, so a finger joining it needs no slop of its own.
      pointer.route = { kind: 'gesture' };
      this.gesturePointerIds.push(pointer.pointerId);
      return [this.changeGesture()];
    }
    const others = this.tentativeTouches().filter((other) => other !== pointer);
    if (others.length > 0) {
      pointer.hadCompany = true;
      for (const other of others) {
        other.hadCompany = true;
      }
    }
    return [{ type: 'defer', pointerId: pointer.pointerId, shouldCapture: false }];
  }

  private handleMove(fact: PointerMoveFact): ArbiterDecision[] {
    const pointer = this.pointers.get(fact.pointerId);
    if (pointer === undefined) {
      return [];
    }
    pointer.pathLengthPx += Math.hypot(
      fact.surfacePoint.x - pointer.lastPoint.x,
      fact.surfacePoint.y - pointer.lastPoint.y,
    );
    pointer.lastPoint = fact.surfacePoint;
    pointer.reachPx = Math.max(
      pointer.reachPx,
      Math.hypot(
        fact.surfacePoint.x - pointer.downPoint.x,
        fact.surfacePoint.y - pointer.downPoint.y,
      ),
    );

    if (
      pointer.pointerType === 'touch' &&
      pointer.route.kind !== 'ignored' &&
      fact.contactSizePx > PALM_CONTACT_SIZE_PX
    ) {
      return this.rejectTouch(pointer, 'large-contact');
    }
    if (pointer.route.kind !== 'tentative') {
      return [];
    }
    if (pointer.pointerType === 'touch') {
      return pointer.reachPx >= TOUCH_SLOP_PX ? this.resolveTentativeTouch(pointer) : [];
    }
    return pointer.reachPx >= TAP_MAX_DISTANCE_PX
      ? [this.startStrokeIfFree(pointer, 'pan', 'text-tool-drag', true)]
      : [];
  }

  /** A tentative touch has moved past the slop: it becomes a gesture or a stroke. */
  private resolveTentativeTouch(pointer: TrackedPointer): ArbiterDecision[] {
    const context = pointer.context;
    const waiting = this.tentativeTouches();
    const others = waiting.filter((other) => other !== pointer);
    const navigates =
      others.length > 0 ||
      context.inputMode === 'pen-draws-touch-navigates' ||
      // There is nothing to draw with the text tool: a finger scrolls, as it does everywhere.
      context.tool === 'text';
    if (!navigates) {
      return [this.startStrokeIfFree(pointer, context.tool, 'selected-tool', true)];
    }
    // A still finger and a moving one make a pinch: the oldest waiting touch joins in.
    const partner = others[0];
    const members = waiting.filter((other) => other === pointer || other === partner);
    const decisions: ArbiterDecision[] = [this.startGesture(members)];
    for (const other of others.slice(1)) {
      decisions.push(this.ignore(other, 'busy'));
    }
    return decisions;
  }

  private handleUp(fact: PointerUpFact): ArbiterDecision[] {
    const pointer = this.pointers.get(fact.pointerId);
    if (pointer === undefined) {
      return [];
    }
    this.pointers.delete(fact.pointerId);
    if (pointer.pointerType === 'pen') {
      this.penContactIds.delete(fact.pointerId);
      this.penLastSeenMs = fact.timeMs;
    }
    const durationMs = fact.timeMs - pointer.downTimeMs;

    switch (pointer.route.kind) {
      case 'stroke': {
        this.strokePointerId = null;
        const isTap =
          pointer.isClickCandidate &&
          pointer.reachPx < TAP_MAX_DISTANCE_PX &&
          durationMs < TAP_MAX_DURATION_MS;
        if (isTap) {
          return [
            { type: 'cancel-stroke', pointerId: pointer.pointerId, reason: 'tap' },
            { type: 'click', pointerId: pointer.pointerId, surfacePoint: fact.surfacePoint },
          ];
        }
        return [{ type: 'end-stroke', pointerId: pointer.pointerId, cause: 'up' }];
      }
      case 'gesture':
        this.gesturePointerIds = this.gesturePointerIds.filter((id) => id !== fact.pointerId);
        return [
          this.gesturePointerIds.length === 0 ? { type: 'end-gesture' } : this.changeGesture(),
        ];
      case 'tentative':
        return this.resolveTap(pointer, fact, durationMs);
      case 'native':
      case 'ignored':
        return [];
    }
  }

  /** A held-back pointer lifted before it showed movement: it was a tap, or nothing. */
  private resolveTap(
    pointer: TrackedPointer,
    fact: PointerUpFact,
    durationMs: number,
  ): ArbiterDecision[] {
    const paperTap: ArbiterDecision = {
      type: 'paper-tap',
      pointerId: pointer.pointerId,
      surfacePoint: fact.surfacePoint,
    };
    if (pointer.pointerType !== 'touch') {
      // Only a mouse with the text tool on paper is held back, and a click has no time limit.
      return [paperTap];
    }
    if (pointer.hadCompany || durationMs >= TAP_MAX_DURATION_MS) {
      return [];
    }
    const context = pointer.context;
    if (context.inputMode === 'touch-draws' && context.tool !== 'text') {
      // The finger is the pen here: a tap is a dot, a tap-select or a tap-erase.
      if (this.strokePointerId !== null) {
        return [];
      }
      const start = this.startStroke(pointer, context.tool, 'selected-tool', true);
      this.strokePointerId = null;
      return [start, { type: 'end-stroke', pointerId: pointer.pointerId, cause: 'up' }];
    }
    if (pointer.targetKind !== 'paper') {
      return [{ type: 'native', pointerId: pointer.pointerId }];
    }
    return context.tool === 'text' ? [paperTap] : [];
  }

  private handleCancel(fact: PointerCancelFact): ArbiterDecision[] {
    const pointer = this.pointers.get(fact.pointerId);
    if (pointer === undefined) {
      return [];
    }
    this.pointers.delete(fact.pointerId);
    if (pointer.pointerType === 'pen') {
      this.penContactIds.delete(fact.pointerId);
      this.penHoverIds.delete(fact.pointerId);
      this.penLastSeenMs = fact.timeMs;
    }
    switch (pointer.route.kind) {
      case 'stroke': {
        this.strokePointerId = null;
        // The platform cancels a touch when it decides the touch was not meant (a palm, a
        // system gesture), so a cancelled finger stroke goes. A pen or mouse stroke is real
        // ink that lost its ending: keep it unless it is too short to be anything.
        const isKept =
          pointer.pointerType !== 'touch' && pointer.pathLengthPx > CANCELLED_STROKE_MIN_LENGTH_PX;
        return [
          isKept
            ? { type: 'end-stroke', pointerId: pointer.pointerId, cause: 'cancel' }
            : { type: 'cancel-stroke', pointerId: pointer.pointerId, reason: 'pointer-cancel' },
        ];
      }
      case 'gesture':
        this.gesturePointerIds = this.gesturePointerIds.filter((id) => id !== fact.pointerId);
        return [this.cancelGesture('pointer-cancel')];
      case 'tentative':
      case 'native':
      case 'ignored':
        return [];
    }
  }

  private handleHover(fact: PointerHoverFact): ArbiterDecision[] {
    if (fact.pointerType !== 'pen') {
      return [];
    }
    this.penHoverIds.add(fact.pointerId);
    this.penLastSeenMs = fact.timeMs;
    return this.rejectTouches();
  }

  private handleLeave(fact: PointerLeaveFact): ArbiterDecision[] {
    if (fact.pointerType === 'pen') {
      this.penHoverIds.delete(fact.pointerId);
      this.penLastSeenMs = fact.timeMs;
    }
    return [];
  }

  private isPenNear(timeMs: number): boolean {
    return (
      this.isPenInRange ||
      (this.penLastSeenMs !== null && timeMs - this.penLastSeenMs < PEN_PALM_GUARD_MS)
    );
  }

  private tentativeTouches(): TrackedPointer[] {
    return [...this.pointers.values()].filter(
      (pointer) => pointer.pointerType === 'touch' && pointer.route.kind === 'tentative',
    );
  }

  private startStroke(
    pointer: TrackedPointer,
    tool: ToolId,
    reason: StrokeReason,
    replaysFromDown: boolean,
  ): ArbiterDecision {
    pointer.route = { kind: 'stroke', tool, reason };
    this.strokePointerId = pointer.pointerId;
    return { type: 'start-stroke', pointerId: pointer.pointerId, tool, reason, replaysFromDown };
  }

  private startStrokeIfFree(
    pointer: TrackedPointer,
    tool: ToolId,
    reason: StrokeReason,
    replaysFromDown: boolean,
  ): ArbiterDecision {
    return this.strokePointerId === null
      ? this.startStroke(pointer, tool, reason, replaysFromDown)
      : this.ignore(pointer, 'busy');
  }

  private gesturePointers(): GesturePointer[] {
    const pointers: GesturePointer[] = [];
    for (const pointerId of this.gesturePointerIds) {
      const pointer = this.pointers.get(pointerId);
      if (pointer !== undefined) {
        pointers.push({ pointerId, surfacePoint: pointer.lastPoint });
      }
    }
    return pointers;
  }

  private startGesture(members: readonly TrackedPointer[]): ArbiterDecision {
    for (const member of members) {
      member.route = { kind: 'gesture' };
    }
    this.gesturePointerIds = members.map((member) => member.pointerId);
    return { type: 'start-gesture', pointers: this.gesturePointers() };
  }

  private changeGesture(): ArbiterDecision {
    return { type: 'change-gesture', pointers: this.gesturePointers() };
  }

  /** Reverts the gesture; the touches that steered it stay dead until they lift. */
  private cancelGesture(reason: CancelReason): ArbiterDecision {
    for (const pointerId of this.gesturePointerIds) {
      const pointer = this.pointers.get(pointerId);
      if (pointer !== undefined) {
        pointer.route = { kind: 'ignored', reason: 'cancelled' };
      }
    }
    this.gesturePointerIds = [];
    return { type: 'cancel-gesture', reason };
  }

  private ignore(pointer: TrackedPointer, reason: IgnoreReason): ArbiterDecision {
    pointer.route = { kind: 'ignored', reason };
    return { type: 'ignore', pointerId: pointer.pointerId, reason };
  }

  private leaveToDom(pointer: TrackedPointer): ArbiterDecision {
    pointer.route = { kind: 'native' };
    return { type: 'native', pointerId: pointer.pointerId };
  }

  /** One touch turned out to be unwanted: undo whatever it was doing and block it. */
  private rejectTouch(pointer: TrackedPointer, reason: CancelReason): ArbiterDecision[] {
    switch (pointer.route.kind) {
      case 'stroke':
        this.strokePointerId = null;
        pointer.route = { kind: 'ignored', reason: 'cancelled' };
        return [{ type: 'cancel-stroke', pointerId: pointer.pointerId, reason }];
      case 'gesture':
        return [this.cancelGesture(reason)];
      case 'tentative':
        return [this.ignore(pointer, reason === 'large-contact' ? 'large-contact' : 'palm')];
      case 'native':
      case 'ignored':
        return [];
    }
  }

  /**
   * A pen landed or came into range: every touch is a resting hand. Strokes and gestures made
   * by touches are undone and the touches blocked until they lift — which is what makes a hand
   * that rests before the pen arrives harmless.
   */
  private rejectTouches(): ArbiterDecision[] {
    const decisions: ArbiterDecision[] = [];
    for (const pointer of this.pointers.values()) {
      if (pointer.pointerType === 'touch') {
        decisions.push(...this.rejectTouch(pointer, 'pen-arrived'));
      }
    }
    return decisions;
  }
}
