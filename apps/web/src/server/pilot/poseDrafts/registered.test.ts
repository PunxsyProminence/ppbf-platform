import { REGISTERED_CLIPS, REGISTERED_MODELS } from './registered';

// ALGO-POSE-SLICE-3C (issue #3005, WORK ITEM 8142877932). The values are written out again here, so that no entry can be added,
// dropped or changed in the list alone. What the server does with them is in ../behaviourDrafts.pg.test.ts.

test('the registered clips are the six synthetic ones, and no other', () => {
  expect(REGISTERED_CLIPS).toEqual([
    'fb16be102059597228ecbd8aacbaff8ece647d234c906c213c752ebe9369bc59',
    'c0524899f90d42d6c88f6e24dd85b15106ff657bb2c8288aba828fb53c09bc4f',
    'ce6dcce2e65ac7057b41aaef3022f4839fe210a31b55eed64482b58f746cf6ca',
    'fd9acc1e189a8499313c5377a5522a0ecd8cf6b61af037a3b69bab9d60e183b8',
    'bbe2baf06dfb20bf1882af12f95a1aa1069b66d80846ac426384db49cce8cfcb',
    '00e702f85f4dddaaaa4906353692692b9268c03e19823e196f7c73c65affff26',
  ]);
});

test('the registered model is the batch-1 export, with its name, file hash and runtime together', () => {
  expect(REGISTERED_MODELS).toEqual([{
    name: 'gate3 tiny192, ontology 0.5, M1 weights (2026-12-26), tiny192_fp32_b1.onnx',
    sha256: '5ef2ba569619b355a147129895b4372ee281a68f23575efe5cfbe58d01b2da09',
    runtime: 'onnxruntime 1.25.1 (Python), CUDAExecutionProvider',
  }]);
});

test('every hash is 64 lowercase hex characters, and none is there twice', () => {
  const hashes = [...REGISTERED_CLIPS, ...REGISTERED_MODELS.map((model) => model.sha256)];
  for (const hash of hashes) expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(new Set(hashes).size).toBe(hashes.length);
});
