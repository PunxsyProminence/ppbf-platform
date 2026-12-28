/**
 * What a pose draft may be made from (docs/current/SHADOW_POSE_LINK_DESIGN.md 5.4, lock 3; App Overwatch 8134910539, Q2 A).
 * Slice 3c filled both lists, by a reviewed PR (issue #3005, 8142877932). Any change to them is another one.
 */

/**
 * The SHA-256 of each synthetic test clip, as the command that made it printed it. All six are synthetic.
 * Source: M2 on the owner's PC, 2026-12-26. The altered copy names clip 03's hash, so it has no entry of its own.
 */
export const REGISTERED_CLIPS: readonly string[] = [
  // The adult set.
  'fb16be102059597228ecbd8aacbaff8ece647d234c906c213c752ebe9369bc59', // 01
  'c0524899f90d42d6c88f6e24dd85b15106ff657bb2c8288aba828fb53c09bc4f', // 02
  'ce6dcce2e65ac7057b41aaef3022f4839fe210a31b55eed64482b58f746cf6ca', // 03
  // The under-18 set: invented figures, no real person.
  'fd9acc1e189a8499313c5377a5522a0ecd8cf6b61af037a3b69bab9d60e183b8', // 01
  'bbe2baf06dfb20bf1882af12f95a1aa1069b66d80846ac426384db49cce8cfcb', // 02
  '00e702f85f4dddaaaa4906353692692b9268c03e19823e196f7c73c65affff26', // 03
];

/**
 * Each model a run file may name: all three must match one entry, so no free text of a run file is ever stored.
 * Source: the run files of M2 on the owner's PC, 2026-12-26, whose clips are the six synthetic ones above. This is the batch-1
 * export, which runs with no CPU fallback; the older tiny192_fp32.onnx is not registered.
 */
export const REGISTERED_MODELS: readonly { readonly name: string; readonly sha256: string; readonly runtime: string }[] = [
  {
    name: 'gate3 tiny192, ontology 0.5, M1 weights (2026-12-26), tiny192_fp32_b1.onnx',
    sha256: '5ef2ba569619b355a147129895b4372ee281a68f23575efe5cfbe58d01b2da09',
    runtime: 'onnxruntime 1.25.1 (Python), CUDAExecutionProvider',
  },
];
