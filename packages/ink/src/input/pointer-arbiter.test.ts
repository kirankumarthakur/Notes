import type { Point } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import type { SurfaceTargetKind } from '../surface-host';
import type {
  ArbiterContext,
  ArbiterDecision,
  PointerDownFact,
  PointerFact,
  PointerRoute,
  StrokeReason,
} from './pointer-arbiter';
import { PointerArbiter } from './pointer-arbiter';
import type { PointerKind } from './pointer-sample';
import type { ToolId } from './tool-id';

const PEN = 1;
const FINGER = 10;
const SECOND_FINGER = 11;
const THIRD_FINGER = 12;
const MOUSE = 20;

const ORIGIN: Point = { x: 100, y: 100 };

const PEN_MODE: ArbiterContext = {
  tool: 'pen',
  inputMode: 'pen-draws-touch-navigates',
  lastDrawTool: 'pen',
  isSpaceHeld: false,
};
const TOUCH_MODE: ArbiterContext = { ...PEN_MODE, inputMode: 'touch-draws' };

function at(x: number, y = 100): Point {
  return { x, y };
}

function down(
  pointerType: PointerKind,
  pointerId: number,
  timeMs: number,
  options: Partial<Omit<PointerDownFact, 'type' | 'pointerId' | 'pointerType' | 'timeMs'>> = {},
): PointerFact {
  return {
    type: 'down',
    pointerId,
    pointerType,
    timeMs,
    surfacePoint: ORIGIN,
    buttons: 1,
    contactSizePx: pointerType === 'touch' ? 12 : 1,
    targetKind: 'paper',
    ...options,
  };
}

function move(
  pointerId: number,
  timeMs: number,
  surfacePoint: Point,
  contactSizePx = 12,
): PointerFact {
  return { type: 'move', pointerId, timeMs, surfacePoint, contactSizePx };
}

function up(pointerId: number, timeMs: number, surfacePoint: Point = ORIGIN): PointerFact {
  return { type: 'up', pointerId, timeMs, surfacePoint };
}

function cancel(pointerId: number, timeMs: number): PointerFact {
  return { type: 'cancel', pointerId, timeMs };
}

function hover(pointerId: number, timeMs: number): PointerFact {
  return { type: 'hover', pointerId, pointerType: 'pen', timeMs };
}

function leave(pointerId: number, timeMs: number): PointerFact {
  return { type: 'leave', pointerId, pointerType: 'pen', timeMs };
}

/** One row of a state-machine table: a fact and exactly the decisions it must produce. */
type Step = readonly [fact: PointerFact, decisions: readonly ArbiterDecision[]];

interface Scenario {
  readonly name: string;
  readonly context: ArbiterContext;
  readonly steps: readonly Step[];
  /** Routes expected once every step has run. */
  readonly routes?: Readonly<Record<number, PointerRoute | null>>;
}

function runScenario(scenario: Scenario): void {
  const arbiter = new PointerArbiter();
  scenario.steps.forEach(([fact, expected], index) => {
    const label = `step ${index + 1}: ${fact.type} of pointer ${fact.pointerId}, ${fact.timeMs} ms`;
    expect(arbiter.handle(fact, scenario.context), label).toEqual(expected);
  });
  for (const [pointerId, route] of Object.entries(scenario.routes ?? {})) {
    expect(arbiter.routeOf(Number(pointerId)), `route of pointer ${pointerId}`).toEqual(route);
  }
}

function describeScenarios(title: string, scenarios: readonly Scenario[]): void {
  describe(title, () => {
    it.each(scenarios)('$name', (scenario) => {
      runScenario(scenario);
    });
  });
}

const START_PEN: ArbiterDecision = {
  type: 'start-stroke',
  pointerId: PEN,
  tool: 'pen',
  reason: 'selected-tool',
  replaysFromDown: false,
};

describe('routing at pointerdown', () => {
  interface Row {
    readonly name: string;
    readonly pointerType: PointerKind;
    readonly buttons?: number;
    readonly targetKind?: SurfaceTargetKind;
    readonly context?: Partial<ArbiterContext>;
    readonly decision: ArbiterDecision;
  }
  const pointerId = 5;
  const stroke = (tool: ToolId, reason: StrokeReason): ArbiterDecision => ({
    type: 'start-stroke',
    pointerId,
    tool,
    reason,
    replaysFromDown: false,
  });

  const rows: readonly Row[] = [
    {
      name: 'pen, eraser end → eraser for this stroke',
      pointerType: 'pen',
      buttons: 32,
      decision: stroke('eraser', 'eraser-end'),
    },
    {
      name: 'pen, eraser end with the text tool over text → still the eraser',
      pointerType: 'pen',
      buttons: 32,
      targetKind: 'text-block',
      context: { tool: 'text' },
      decision: stroke('eraser', 'eraser-end'),
    },
    {
      name: 'pen, barrel button → lasso for this stroke',
      pointerType: 'pen',
      buttons: 2,
      context: { tool: 'highlighter' },
      decision: stroke('lasso', 'barrel-button'),
    },
    {
      name: 'pen, ink tool selected → that tool',
      pointerType: 'pen',
      context: { tool: 'highlighter' },
      decision: stroke('highlighter', 'selected-tool'),
    },
    {
      name: 'pen, ink tool over a text block → still that tool',
      pointerType: 'pen',
      targetKind: 'text-block',
      context: { tool: 'eraser' },
      decision: stroke('eraser', 'selected-tool'),
    },
    {
      name: 'pen, text tool → draws with the last-used pen preset',
      pointerType: 'pen',
      context: { tool: 'text', lastDrawTool: 'highlighter' },
      decision: stroke('highlighter', 'text-tool-pen'),
    },
    {
      name: 'mouse, text tool over a text block → native',
      pointerType: 'mouse',
      targetKind: 'text-block',
      context: { tool: 'text' },
      decision: { type: 'native', pointerId },
    },
    {
      name: 'mouse, text tool over an interactive element → native',
      pointerType: 'mouse',
      targetKind: 'interactive',
      context: { tool: 'text' },
      decision: { type: 'native', pointerId },
    },
    {
      name: 'mouse, text tool on empty paper → held back until it moves or lifts',
      pointerType: 'mouse',
      context: { tool: 'text' },
      decision: { type: 'defer', pointerId, shouldCapture: true },
    },
    {
      name: 'mouse, ink tool, primary button → that tool',
      pointerType: 'mouse',
      targetKind: 'text-block',
      context: { tool: 'lasso' },
      decision: stroke('lasso', 'selected-tool'),
    },
    {
      name: 'mouse, ink tool, secondary button → lasso for this stroke',
      pointerType: 'mouse',
      buttons: 2,
      decision: stroke('lasso', 'barrel-button'),
    },
    {
      name: 'mouse, text tool, secondary button → native (the context menu)',
      pointerType: 'mouse',
      buttons: 2,
      context: { tool: 'text' },
      decision: { type: 'native', pointerId },
    },
    {
      name: 'mouse, middle button → pan',
      pointerType: 'mouse',
      buttons: 4,
      targetKind: 'text-block',
      context: { tool: 'text' },
      decision: stroke('pan', 'pan-modifier'),
    },
    {
      name: 'mouse, space held → pan',
      pointerType: 'mouse',
      context: { tool: 'pen', isSpaceHeld: true },
      decision: stroke('pan', 'pan-modifier'),
    },
    {
      name: 'mouse, pan tool → the pan tool',
      pointerType: 'mouse',
      context: { tool: 'pan' },
      decision: stroke('pan', 'selected-tool'),
    },
    {
      name: 'mouse, a button the engine has no use for → native',
      pointerType: 'mouse',
      buttons: 8,
      decision: { type: 'native', pointerId },
    },
    {
      name: 'touch → held back, uncaptured, whatever the mode',
      pointerType: 'touch',
      context: { inputMode: 'touch-draws' },
      decision: { type: 'defer', pointerId, shouldCapture: false },
    },
    {
      name: 'touch with a contact larger than 40 px → ignored as a palm',
      pointerType: 'touch',
      decision: { type: 'ignore', pointerId, reason: 'large-contact' },
    },
  ];

  it.each(rows)('$name', (row) => {
    const arbiter = new PointerArbiter();
    const isLargeContact = row.decision.type === 'ignore';
    const fact = down(row.pointerType, pointerId, 0, {
      buttons: row.buttons ?? 1,
      targetKind: row.targetKind ?? 'paper',
      ...(isLargeContact ? { contactSizePx: 41 } : {}),
    });
    expect(arbiter.handle(fact, { ...PEN_MODE, ...row.context })).toEqual([row.decision]);
  });
});

describeScenarios('pen strokes', [
  {
    name: 'a stroke runs from down to up and frees the surface',
    context: PEN_MODE,
    steps: [
      [down('pen', PEN, 0), [START_PEN]],
      [move(PEN, 8, at(120)), []],
      [up(PEN, 16, at(140)), [{ type: 'end-stroke', pointerId: PEN, cause: 'up' }]],
      [down('pen', PEN, 600), [START_PEN]],
    ],
    routes: { [PEN]: { kind: 'stroke', tool: 'pen', reason: 'selected-tool' } },
  },
  {
    name: 'a button change mid-stroke is ignored: the route holds until the pen lifts',
    context: PEN_MODE,
    steps: [
      [
        down('pen', PEN, 0, { buttons: 32 }),
        [{ ...START_PEN, tool: 'eraser', reason: 'eraser-end' }],
      ],
      [move(PEN, 8, at(150)), []],
    ],
    routes: { [PEN]: { kind: 'stroke', tool: 'eraser', reason: 'eraser-end' } },
  },
  {
    name: 'text tool: a quick tap on a text block is withdrawn and delivered as a click',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [
        down('pen', PEN, 0, { targetKind: 'text-block' }),
        [{ ...START_PEN, reason: 'text-tool-pen' }],
      ],
      [move(PEN, 40, at(103)), []],
      [
        up(PEN, 120, at(103)),
        [
          { type: 'cancel-stroke', pointerId: PEN, reason: 'tap' },
          { type: 'click', pointerId: PEN, surfacePoint: at(103) },
        ],
      ],
    ],
    routes: { [PEN]: null },
  },
  {
    name: 'text tool: a drag over a text block draws',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [
        down('pen', PEN, 0, { targetKind: 'text-block' }),
        [{ ...START_PEN, reason: 'text-tool-pen' }],
      ],
      [move(PEN, 40, at(106)), []],
      [up(PEN, 120, at(101)), [{ type: 'end-stroke', pointerId: PEN, cause: 'up' }]],
    ],
  },
  {
    name: 'text tool: a still press of 300 ms or more is ink, not a click',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [
        down('pen', PEN, 0, { targetKind: 'interactive' }),
        [{ ...START_PEN, reason: 'text-tool-pen' }],
      ],
      [up(PEN, 300), [{ type: 'end-stroke', pointerId: PEN, cause: 'up' }]],
    ],
  },
  {
    name: 'text tool: a tap on empty paper stays a dot',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [down('pen', PEN, 0), [{ ...START_PEN, reason: 'text-tool-pen' }]],
      [up(PEN, 80), [{ type: 'end-stroke', pointerId: PEN, cause: 'up' }]],
    ],
  },
  {
    name: 'pointercancel commits a stroke longer than a few pixels',
    context: PEN_MODE,
    steps: [
      [down('pen', PEN, 0), [START_PEN]],
      [move(PEN, 8, at(130)), []],
      [cancel(PEN, 16), [{ type: 'end-stroke', pointerId: PEN, cause: 'cancel' }]],
    ],
    routes: { [PEN]: null },
  },
  {
    name: 'pointercancel discards a stroke that is only a few pixels long',
    context: PEN_MODE,
    steps: [
      [down('pen', PEN, 0), [START_PEN]],
      [move(PEN, 8, at(103)), []],
      [cancel(PEN, 16), [{ type: 'cancel-stroke', pointerId: PEN, reason: 'pointer-cancel' }]],
    ],
  },
  {
    name: 'a second tool pointer is ignored while a stroke is in progress',
    context: PEN_MODE,
    steps: [
      [down('pen', PEN, 0), [START_PEN]],
      [down('mouse', MOUSE, 10), [{ type: 'ignore', pointerId: MOUSE, reason: 'busy' }]],
      [up(MOUSE, 20), []],
      [up(PEN, 30), [{ type: 'end-stroke', pointerId: PEN, cause: 'up' }]],
    ],
  },
  {
    name: 'a pointer that lands twice has its lost stroke wound up first',
    context: PEN_MODE,
    steps: [
      [down('pen', PEN, 0), [START_PEN]],
      [move(PEN, 8, at(150)), []],
      [down('pen', PEN, 100), [{ type: 'end-stroke', pointerId: PEN, cause: 'cancel' }, START_PEN]],
    ],
  },
]);

describeScenarios('palm rejection (I4)', [
  {
    name: 'hand before pen: a resting touch is blocked when the pen lands',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [move(FINGER, 50, at(104)), []],
      [down('pen', PEN, 800), [{ type: 'ignore', pointerId: FINGER, reason: 'palm' }, START_PEN]],
      [move(FINGER, 900, at(160)), []],
      [up(FINGER, 1000, at(160)), []],
    ],
    routes: { [FINGER]: null, [PEN]: { kind: 'stroke', tool: 'pen', reason: 'selected-tool' } },
  },
  {
    name: 'hand before pen: a pan the hand started is reverted when the pen lands',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 50, at(115)),
        [{ type: 'start-gesture', pointers: [{ pointerId: FINGER, surfacePoint: at(115) }] }],
      ],
      [move(FINGER, 60, at(130)), []],
      [down('pen', PEN, 200), [{ type: 'cancel-gesture', reason: 'pen-arrived' }, START_PEN]],
      [move(FINGER, 210, at(180)), []],
      [up(FINGER, 300, at(180)), []],
    ],
  },
  {
    name: 'hand before pen: a hovering pen is enough to revert a pinch',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        down('touch', SECOND_FINGER, 10, { surfacePoint: at(300) }),
        [{ type: 'defer', pointerId: SECOND_FINGER, shouldCapture: false }],
      ],
      [
        move(SECOND_FINGER, 30, at(320)),
        [
          {
            type: 'start-gesture',
            pointers: [
              { pointerId: FINGER, surfacePoint: ORIGIN },
              { pointerId: SECOND_FINGER, surfacePoint: at(320) },
            ],
          },
        ],
      ],
      [hover(PEN, 100), [{ type: 'cancel-gesture', reason: 'pen-arrived' }]],
      [move(FINGER, 110, at(50)), []],
      [up(FINGER, 200), []],
      [up(SECOND_FINGER, 210), []],
    ],
    routes: { [FINGER]: null, [SECOND_FINGER]: null },
  },
  {
    name: 'a touch that lands while the pen is down is a palm until it lifts',
    context: PEN_MODE,
    steps: [
      [down('pen', PEN, 0), [START_PEN]],
      [down('touch', FINGER, 100), [{ type: 'ignore', pointerId: FINGER, reason: 'palm' }]],
      [up(PEN, 200), [{ type: 'end-stroke', pointerId: PEN, cause: 'up' }]],
      [move(FINGER, 2000, at(200)), []],
      [up(FINGER, 2100, at(200)), []],
    ],
  },
  {
    name: 'palm between words: a touch within 500 ms of the pen lifting is ignored',
    context: PEN_MODE,
    steps: [
      [down('pen', PEN, 0), [START_PEN]],
      [up(PEN, 100), [{ type: 'end-stroke', pointerId: PEN, cause: 'up' }]],
      [down('touch', FINGER, 599), [{ type: 'ignore', pointerId: FINGER, reason: 'palm' }]],
      [move(FINGER, 700, at(150)), []],
      [down('pen', PEN, 900), [START_PEN]],
      [up(PEN, 1000), [{ type: 'end-stroke', pointerId: PEN, cause: 'up' }]],
      [up(FINGER, 1100, at(150)), []],
    ],
  },
  {
    name: 'a touch 500 ms after the pen lifted, with the pen out of range, navigates again',
    context: PEN_MODE,
    steps: [
      [down('pen', PEN, 0), [START_PEN]],
      [up(PEN, 100), [{ type: 'end-stroke', pointerId: PEN, cause: 'up' }]],
      [down('touch', FINGER, 600), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
    ],
  },
  {
    name: 'a hovering pen keeps touches out for as long as it hovers',
    context: PEN_MODE,
    steps: [
      [hover(PEN, 0), []],
      [down('touch', FINGER, 5000), [{ type: 'ignore', pointerId: FINGER, reason: 'palm' }]],
      [up(FINGER, 5100), []],
      [leave(PEN, 6000), []],
      [down('touch', FINGER, 6499), [{ type: 'ignore', pointerId: FINGER, reason: 'palm' }]],
      [up(FINGER, 6500), []],
      [down('touch', FINGER, 6500), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
    ],
  },
  {
    name: 'touch draws: a finger stroke in progress is discarded when a pen lands',
    context: TOUCH_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 200, at(140)),
        [
          {
            type: 'start-stroke',
            pointerId: FINGER,
            tool: 'pen',
            reason: 'selected-tool',
            replaysFromDown: true,
          },
        ],
      ],
      [
        down('pen', PEN, 400),
        [{ type: 'cancel-stroke', pointerId: FINGER, reason: 'pen-arrived' }, START_PEN],
      ],
      [up(FINGER, 500), []],
    ],
  },
]);

describeScenarios('tentative touches', [
  {
    name: 'a touch does nothing until it has moved 10 px, then pans from where it is',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [move(FINGER, 10, at(105)), []],
      [move(FINGER, 20, at(109.9)), []],
      [
        move(FINGER, 30, at(110)),
        [{ type: 'start-gesture', pointers: [{ pointerId: FINGER, surfacePoint: at(110) }] }],
      ],
      [move(FINGER, 40, at(150)), []],
      [up(FINGER, 50, at(150)), [{ type: 'end-gesture' }]],
    ],
    routes: { [FINGER]: null },
  },
  {
    name: 'a contact that grows past 40 px while waiting is a palm',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 10, at(102), 55),
        [{ type: 'ignore', pointerId: FINGER, reason: 'large-contact' }],
      ],
      [move(FINGER, 20, at(160), 12), []],
      [up(FINGER, 30, at(160)), []],
    ],
  },
  {
    name: 'a contact that grows past 40 px while panning reverts the pan',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 10, at(120)),
        [{ type: 'start-gesture', pointers: [{ pointerId: FINGER, surfacePoint: at(120) }] }],
      ],
      [move(FINGER, 20, at(130), 48), [{ type: 'cancel-gesture', reason: 'large-contact' }]],
      [move(FINGER, 30, at(160), 12), []],
      [up(FINGER, 40, at(160)), []],
    ],
  },
  {
    name: 'a tap on a text block is delivered natively',
    context: PEN_MODE,
    steps: [
      [
        down('touch', FINGER, 0, { targetKind: 'text-block' }),
        [{ type: 'defer', pointerId: FINGER, shouldCapture: false }],
      ],
      [up(FINGER, 90), [{ type: 'native', pointerId: FINGER }]],
    ],
  },
  {
    name: 'a tap on an interactive element is delivered natively',
    context: PEN_MODE,
    steps: [
      [
        down('touch', FINGER, 0, { targetKind: 'interactive' }),
        [{ type: 'defer', pointerId: FINGER, shouldCapture: false }],
      ],
      [up(FINGER, 90), [{ type: 'native', pointerId: FINGER }]],
    ],
  },
  {
    name: 'a tap on empty paper with the text tool asks the host for a text block',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [up(FINGER, 90, at(102)), [{ type: 'paper-tap', pointerId: FINGER, surfacePoint: at(102) }]],
    ],
  },
  {
    name: 'a tap on empty paper with an ink tool does nothing when touch navigates',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [up(FINGER, 90), []],
    ],
  },
  {
    name: 'a long still press is not a tap',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [up(FINGER, 300), []],
    ],
  },
  {
    name: 'two fingers lifting together are not two taps',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        down('touch', SECOND_FINGER, 20, { surfacePoint: at(200) }),
        [{ type: 'defer', pointerId: SECOND_FINGER, shouldCapture: false }],
      ],
      [up(FINGER, 80), []],
      [up(SECOND_FINGER, 90, at(200)), []],
    ],
  },
  {
    name: 'with the text tool a finger pans even where touch draws',
    context: { ...TOUCH_MODE, tool: 'text' },
    steps: [
      [
        down('touch', FINGER, 0, { targetKind: 'text-block' }),
        [{ type: 'defer', pointerId: FINGER, shouldCapture: false }],
      ],
      [
        move(FINGER, 30, at(100, 130)),
        [{ type: 'start-gesture', pointers: [{ pointerId: FINGER, surfacePoint: at(100, 130) }] }],
      ],
    ],
    routes: { [FINGER]: { kind: 'gesture' } },
  },
]);

describeScenarios('cancelled touches', [
  {
    name: 'pointercancel on a panning touch reverts the pan',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 10, at(130)),
        [{ type: 'start-gesture', pointers: [{ pointerId: FINGER, surfacePoint: at(130) }] }],
      ],
      [cancel(FINGER, 20), [{ type: 'cancel-gesture', reason: 'pointer-cancel' }]],
      [down('touch', FINGER, 30), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
    ],
  },
  {
    name: 'pointercancel on one finger of a pinch reverts it and blocks the other finger',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 10, at(130)),
        [{ type: 'start-gesture', pointers: [{ pointerId: FINGER, surfacePoint: at(130) }] }],
      ],
      [
        down('touch', SECOND_FINGER, 20, { surfacePoint: at(300) }),
        [
          {
            type: 'change-gesture',
            pointers: [
              { pointerId: FINGER, surfacePoint: at(130) },
              { pointerId: SECOND_FINGER, surfacePoint: at(300) },
            ],
          },
        ],
      ],
      [cancel(SECOND_FINGER, 30), [{ type: 'cancel-gesture', reason: 'pointer-cancel' }]],
      [move(FINGER, 40, at(200)), []],
      [up(FINGER, 50, at(200)), []],
    ],
  },
  {
    name: 'pointercancel on a waiting touch leaves no trace',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [cancel(FINGER, 20), []],
      [up(FINGER, 30), []],
    ],
    routes: { [FINGER]: null },
  },
  {
    name: 'touch draws: pointercancel discards a finger stroke however long it is',
    context: TOUCH_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 200, at(180)),
        [
          {
            type: 'start-stroke',
            pointerId: FINGER,
            tool: 'pen',
            reason: 'selected-tool',
            replaysFromDown: true,
          },
        ],
      ],
      [
        cancel(FINGER, 300),
        [{ type: 'cancel-stroke', pointerId: FINGER, reason: 'pointer-cancel' }],
      ],
    ],
  },
]);

describeScenarios('two fingers', [
  {
    name: 'touch navigates: a second finger joins a pan as a pinch, and leaves it as a pan',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 10, at(120)),
        [{ type: 'start-gesture', pointers: [{ pointerId: FINGER, surfacePoint: at(120) }] }],
      ],
      [
        down('touch', SECOND_FINGER, 500, { surfacePoint: at(300) }),
        [
          {
            type: 'change-gesture',
            pointers: [
              { pointerId: FINGER, surfacePoint: at(120) },
              { pointerId: SECOND_FINGER, surfacePoint: at(300) },
            ],
          },
        ],
      ],
      [
        down('touch', THIRD_FINGER, 510, { surfacePoint: at(400) }),
        [{ type: 'ignore', pointerId: THIRD_FINGER, reason: 'busy' }],
      ],
      [move(SECOND_FINGER, 520, at(340)), []],
      [
        up(FINGER, 600, at(120)),
        [
          {
            type: 'change-gesture',
            pointers: [{ pointerId: SECOND_FINGER, surfacePoint: at(340) }],
          },
        ],
      ],
      [up(SECOND_FINGER, 700, at(340)), [{ type: 'end-gesture' }]],
      [up(THIRD_FINGER, 800, at(400)), []],
    ],
  },
  {
    name: 'two still fingers pinch once either moves 10 px; a third waiting finger is dropped',
    context: PEN_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        down('touch', SECOND_FINGER, 5, { surfacePoint: at(300) }),
        [{ type: 'defer', pointerId: SECOND_FINGER, shouldCapture: false }],
      ],
      [
        down('touch', THIRD_FINGER, 8, { surfacePoint: at(400) }),
        [{ type: 'defer', pointerId: THIRD_FINGER, shouldCapture: false }],
      ],
      [
        move(SECOND_FINGER, 30, at(315)),
        [
          {
            type: 'start-gesture',
            pointers: [
              { pointerId: FINGER, surfacePoint: ORIGIN },
              { pointerId: SECOND_FINGER, surfacePoint: at(315) },
            ],
          },
          { type: 'ignore', pointerId: THIRD_FINGER, reason: 'busy' },
        ],
      ],
    ],
    routes: {
      [FINGER]: { kind: 'gesture' },
      [SECOND_FINGER]: { kind: 'gesture' },
      [THIRD_FINGER]: { kind: 'ignored', reason: 'busy' },
    },
  },
  {
    name: 'touch draws: one finger uses the selected tool once it has moved 10 px',
    context: { ...TOUCH_MODE, tool: 'eraser' },
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [move(FINGER, 20, at(106)), []],
      [
        move(FINGER, 40, at(112)),
        [
          {
            type: 'start-stroke',
            pointerId: FINGER,
            tool: 'eraser',
            reason: 'selected-tool',
            replaysFromDown: true,
          },
        ],
      ],
      [up(FINGER, 900, at(300)), [{ type: 'end-stroke', pointerId: FINGER, cause: 'up' }]],
    ],
  },
  {
    name: 'touch draws: a tap is a complete stroke of the selected tool, even over text',
    context: { ...TOUCH_MODE, tool: 'lasso' },
    steps: [
      [
        down('touch', FINGER, 0, { targetKind: 'text-block' }),
        [{ type: 'defer', pointerId: FINGER, shouldCapture: false }],
      ],
      [
        up(FINGER, 100),
        [
          {
            type: 'start-stroke',
            pointerId: FINGER,
            tool: 'lasso',
            reason: 'selected-tool',
            replaysFromDown: true,
          },
          { type: 'end-stroke', pointerId: FINGER, cause: 'up' },
        ],
      ],
      [down('touch', FINGER, 1000), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
    ],
  },
  {
    name: 'touch draws: two fingers that land before either moves pan and pinch',
    context: TOUCH_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        down('touch', SECOND_FINGER, 40, { surfacePoint: at(300) }),
        [{ type: 'defer', pointerId: SECOND_FINGER, shouldCapture: false }],
      ],
      [
        move(FINGER, 60, at(100, 115)),
        [
          {
            type: 'start-gesture',
            pointers: [
              { pointerId: FINGER, surfacePoint: at(100, 115) },
              { pointerId: SECOND_FINGER, surfacePoint: at(300) },
            ],
          },
        ],
      ],
    ],
  },
  {
    name: 'second-finger rule: a stroke under 150 ms old is discarded for a pinch, however long',
    context: TOUCH_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 50, at(160)),
        [
          {
            type: 'start-stroke',
            pointerId: FINGER,
            tool: 'pen',
            reason: 'selected-tool',
            replaysFromDown: true,
          },
        ],
      ],
      [
        down('touch', SECOND_FINGER, 149, { surfacePoint: at(300) }),
        [
          { type: 'cancel-stroke', pointerId: FINGER, reason: 'second-finger' },
          {
            type: 'start-gesture',
            pointers: [
              { pointerId: FINGER, surfacePoint: at(160) },
              { pointerId: SECOND_FINGER, surfacePoint: at(300) },
            ],
          },
        ],
      ],
      [
        up(FINGER, 400, at(160)),
        [
          {
            type: 'change-gesture',
            pointers: [{ pointerId: SECOND_FINGER, surfacePoint: at(300) }],
          },
        ],
      ],
      [up(SECOND_FINGER, 500, at(300)), [{ type: 'end-gesture' }]],
    ],
  },
  {
    name: 'second-finger rule: a stroke under 20 px long is discarded for a pinch, however old',
    context: TOUCH_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 400, at(115)),
        [
          {
            type: 'start-stroke',
            pointerId: FINGER,
            tool: 'pen',
            reason: 'selected-tool',
            replaysFromDown: true,
          },
        ],
      ],
      [
        down('touch', SECOND_FINGER, 2000, { surfacePoint: at(300) }),
        [
          { type: 'cancel-stroke', pointerId: FINGER, reason: 'second-finger' },
          {
            type: 'start-gesture',
            pointers: [
              { pointerId: FINGER, surfacePoint: at(115) },
              { pointerId: SECOND_FINGER, surfacePoint: at(300) },
            ],
          },
        ],
      ],
    ],
    routes: { [FINGER]: { kind: 'gesture' }, [SECOND_FINGER]: { kind: 'gesture' } },
  },
  {
    name: 'second-finger rule: an established stroke carries on and the second finger is ignored',
    context: TOUCH_MODE,
    steps: [
      [down('touch', FINGER, 0), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 100, at(120)),
        [
          {
            type: 'start-stroke',
            pointerId: FINGER,
            tool: 'pen',
            reason: 'selected-tool',
            replaysFromDown: true,
          },
        ],
      ],
      [
        down('touch', SECOND_FINGER, 150, { surfacePoint: at(300) }),
        [{ type: 'ignore', pointerId: SECOND_FINGER, reason: 'busy' }],
      ],
      [up(SECOND_FINGER, 200, at(300)), []],
      [up(FINGER, 300, at(120)), [{ type: 'end-stroke', pointerId: FINGER, cause: 'up' }]],
    ],
  },
]);

describeScenarios('mouse', [
  {
    name: 'text tool: a click on empty paper asks the host for a text block',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [down('mouse', MOUSE, 0), [{ type: 'defer', pointerId: MOUSE, shouldCapture: true }]],
      [move(MOUSE, 400, at(104)), []],
      [up(MOUSE, 900, at(104)), [{ type: 'paper-tap', pointerId: MOUSE, surfacePoint: at(104) }]],
    ],
  },
  {
    name: 'text tool: a drag on empty paper pans from where the mouse went down',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [down('mouse', MOUSE, 0), [{ type: 'defer', pointerId: MOUSE, shouldCapture: true }]],
      [
        move(MOUSE, 30, at(106)),
        [
          {
            type: 'start-stroke',
            pointerId: MOUSE,
            tool: 'pan',
            reason: 'text-tool-drag',
            replaysFromDown: true,
          },
        ],
      ],
      [up(MOUSE, 200, at(101)), [{ type: 'end-stroke', pointerId: MOUSE, cause: 'up' }]],
    ],
  },
  {
    name: 'a natively handled mouse is left alone from down to up',
    context: { ...PEN_MODE, tool: 'text' },
    steps: [
      [
        down('mouse', MOUSE, 0, { targetKind: 'text-block' }),
        [{ type: 'native', pointerId: MOUSE }],
      ],
      [move(MOUSE, 10, at(300)), []],
      [up(MOUSE, 20, at(300)), []],
    ],
  },
  {
    name: 'a mouse does not disturb a touch gesture, and hovering mice are not pens',
    context: PEN_MODE,
    steps: [
      [{ type: 'hover', pointerId: MOUSE, pointerType: 'mouse', timeMs: 0 }, []],
      [down('touch', FINGER, 10), [{ type: 'defer', pointerId: FINGER, shouldCapture: false }]],
      [
        move(FINGER, 20, at(130)),
        [{ type: 'start-gesture', pointers: [{ pointerId: FINGER, surfacePoint: at(130) }] }],
      ],
      [
        down('mouse', MOUSE, 30),
        [
          {
            type: 'start-stroke',
            pointerId: MOUSE,
            tool: 'pen',
            reason: 'selected-tool',
            replaysFromDown: false,
          },
        ],
      ],
    ],
    routes: { [FINGER]: { kind: 'gesture' } },
  },
]);

describe('PointerArbiter state', () => {
  it('holds the context a pointer landed in, whatever the tool is changed to later', () => {
    const arbiter = new PointerArbiter();
    arbiter.handle(down('touch', FINGER, 0), TOUCH_MODE);
    const decisions = arbiter.handle(move(FINGER, 20, at(130)), { ...PEN_MODE, tool: 'text' });
    expect(decisions).toEqual([
      {
        type: 'start-stroke',
        pointerId: FINGER,
        tool: 'pen',
        reason: 'selected-tool',
        replaysFromDown: true,
      },
    ]);
  });

  it('reports whether a pen is in range', () => {
    const arbiter = new PointerArbiter();
    expect(arbiter.isPenInRange).toBe(false);
    arbiter.handle(hover(PEN, 0), PEN_MODE);
    expect(arbiter.isPenInRange).toBe(true);
    arbiter.handle(down('pen', PEN, 10), PEN_MODE);
    arbiter.handle(up(PEN, 20), PEN_MODE);
    expect(arbiter.isPenInRange).toBe(true);
    arbiter.handle(leave(PEN, 30), PEN_MODE);
    expect(arbiter.isPenInRange).toBe(false);
  });

  it('ignores moves, lifts and cancels of pointers it never saw land', () => {
    const arbiter = new PointerArbiter();
    expect(arbiter.handle(move(99, 0, ORIGIN), PEN_MODE)).toEqual([]);
    expect(arbiter.handle(up(99, 1), PEN_MODE)).toEqual([]);
    expect(arbiter.handle(cancel(99, 2), PEN_MODE)).toEqual([]);
    expect(arbiter.routeOf(99)).toBeNull();
  });

  it('abandons everything on reset and forgets the pen', () => {
    const arbiter = new PointerArbiter();
    arbiter.handle(down('touch', FINGER, 0), PEN_MODE);
    arbiter.handle(move(FINGER, 10, at(130)), PEN_MODE);
    arbiter.handle(down('mouse', MOUSE, 20), PEN_MODE);
    arbiter.handle(hover(PEN, 25), PEN_MODE);
    // The hovering pen has already reverted the touch gesture; only the mouse stroke is left.
    expect(arbiter.reset()).toEqual([{ type: 'cancel-stroke', pointerId: MOUSE, reason: 'reset' }]);
    expect(arbiter.isPenInRange).toBe(false);
    expect(arbiter.routeOf(MOUSE)).toBeNull();
    expect(arbiter.handle(down('touch', FINGER, 30), PEN_MODE)).toEqual([
      { type: 'defer', pointerId: FINGER, shouldCapture: false },
    ]);

    arbiter.handle(move(FINGER, 40, at(130)), PEN_MODE);
    expect(arbiter.reset()).toEqual([{ type: 'cancel-gesture', reason: 'reset' }]);
    expect(arbiter.reset()).toEqual([]);
  });
});
