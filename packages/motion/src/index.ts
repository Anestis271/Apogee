export {
  CUBIC_PRESETS,
  REDUCED_FADE_MS,
  SPRING_PRESETS,
  STAGGER_CAP_MS,
  STAGGER_STEP_MS,
  clampZeroOvershootVelocity,
  compileSpringLinear,
  computeSettlingDurationMs,
  evaluateCriticallyDamped,
  perceptualMsToOmega,
  sanitizeDampingRatio,
  sanitizePerceptualMs,
  type CompileSpringLinearOptions,
  type CompiledLinearSpring,
  type CubicPreset,
  type CubicPresetName,
  type SpringPresetName,
  type SpringSamplePoint,
  type SpringState,
} from './spring';

export {
  LIGHT_DOM_MOTION_CSS,
  MOTION_TOKENS,
  SHADOW_DOM_MOTION_CSS,
  buildLightDomMotionCss,
  buildShadowDomMotionCss,
  observeReducedMotion,
  prefersSystemReducedMotion,
  resolveEffectiveMotionTier,
} from './tokens';

export {
  SpringGroup,
  SpringValue,
  getSpringClockStats,
  setGlobalSpringClockSuspended,
  type SpringValueOptions,
} from './driver';

export {
  createPresenceController,
  type PresenceController,
  type PresenceControllerOptions,
  type PresencePhase,
  type PresenceTimingKind,
} from './presence';

export {
  animateFlip,
  animateListReorder,
  captureFlipSnapshot,
  createGlidingIndicator,
  type FlipAnimateOptions,
  type FlipRect,
  type FlipSnapshot,
  type GlidingIndicatorBox,
  type GlidingIndicatorHandle,
  type GlidingIndicatorOptions,
  type GlidingIndicatorPseudoElement,
} from './layout-morph';

export {
  createDetentSpring,
  evaluateMagneticDetent,
  type DetentSpringHandle,
  type DetentSpringOptions,
  type MagneticDetentOptions,
  type MagneticDetentResult,
} from './detent';

export {
  computeStaggerDelayMs,
  createAnimatedNumber,
  createSmoothCaretFollower,
  type AnimatedNumberHandle,
  type AnimatedNumberOptions,
  type SmoothCaretFollowerHandle,
  type SmoothCaretFollowerOptions,
  type StaggerOptions,
} from './data-motion';
