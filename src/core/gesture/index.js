// Public entry of the gesture layer (CONTRACT.md §11.1; owner Backend). Import from here only.
// createGestureEngine defaults its deps to Data's computeHandFeatures / classifyPose (features.js).
export { computeHandFeatures, classifyPose } from './features.js';
export { createCalibrator } from './calibration.js';
export { DEFAULT_GESTURE_CONFIG, CALIBRATION_LIMITS, deriveConfig } from './config.js';
export { createGestureEngine, GESTURE_NAMES } from './engine.js';
