# Bundled libraries (Yard finder phone page)

Downloaded 18/12/2026 from the npm registry tarballs. Each tarball's sha512 was checked against the registry's `dist.integrity`,
unpacked into its own empty folder, and only the files below were copied, unchanged. Nothing from them was run.

| Package | Version | Licence | Files here |
|---|---|---|---|
| jsqr | 1.4.0 | Apache-2.0 | `jsQR.js` |
| tesseract.js | 7.0.0 | Apache-2.0 (bundled parts: MIT, BSD-3-Clause, see the .LICENSE.txt files) | `tesseract/tesseract.min.js`, `tesseract/worker.min.js` |
| tesseract.js-core | 7.0.0 | Apache-2.0 | `tesseract/tesseract-core-lstm.wasm.js` (the non-SIMD LSTM build: runs on every phone) |
| @tesseract.js-data/eng | 1.0.0 | MIT (Tesseract's own eng model: Apache-2.0) | `tesseract/eng.traineddata.gz` (from `4.0.0_best_int/`) |
| onnxruntime-web | 1.31.1 | MIT (`LICENSE-onnxruntime-web.txt`) | `ort/ort.wasm.min.js`, `ort/ort-wasm-simd-threaded.mjs`, `ort/ort-wasm-simd-threaded.wasm` (the WASM-only build: no WebGPU, no WebGL) |
| fast-plate-ocr `cct_s_v2_global` | release `arg-plates` | MIT (`LICENSE-fast-plate-ocr.txt`; the weights are release files of the author's MIT repository and ship no licence file of their own) | `plate/cct_s_v2_global.onnx` (the plate reader: 128x64 RGB in, 10 places x 37 characters out) |

Tarball integrity (npm `dist.integrity`):
- jsqr-1.4.0.tgz `sha512-dxLob7q65Xg2DvstYkRpkYtmKm2sPJ9oFhrhmudT1dZvNFFTlroai3AWSpLey/w5vMcLBXRgOJsbXpdN9HzU/A==`
- tesseract.js-7.0.0.tgz `sha512-exPBkd+z+wM1BuMkx/Bjv43OeLBxhL5kKWsz/9JY+DXcXdiBjiAch0V49QR3oAJqCaL5qURE0vx9Eo+G5YE7mA==`
- tesseract.js-core-7.0.0.tgz `sha512-WnNH518NzmbSq9zgTPeoF8c+xmilS8rFIl1YKbk/ptuuc7p6cLNELNuPAzcmsYw450ca6bLa8j3t0VAtq435Vw==`
- eng-1.0.0.tgz `sha512-mbTumm6KQPUHyzTPQaF3ObXYnx0SqqfV2nabqFVQBwD6Kl7PhGSLSzOlfFTWy0P3BjghaSKA2W9GB19Jk+ZcTg==`

Downloaded 19/12/2026 (the plate engine):
- https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.31.1.tgz `sha512-5GeH+bWQ+HxM10z7erGlsWqryrwMbSvm/1tkIsKTT48g0fI19VXVVC435t4t7VsPdSQeS7NmuZPXrQ73k82URw==`
- https://github.com/ankandrew/cnn-ocr-lp/releases/download/arg-plates/cct_s_v2_global.onnx (5262230 bytes)

Files as copied (sha256):
- `jsQR.js` bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859
- `tesseract/tesseract.min.js` 000c27d9cd0def655f77b36c72a389c0ab13793aa31cb4d7aab56d09c0afbc7e
- `tesseract/worker.min.js` 576b7df7e3393e137e51849357c9adb53fe7ac1bb69bfa06cf3d61520f182c6d
- `tesseract/tesseract-core-lstm.wasm.js` eef5f8b2f8e20e150680b20adaec4a60babafee3adbe8a94583c81fee46e8680
- `tesseract/eng.traineddata.gz` 45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91
- `ort/ort.wasm.min.js` b8a78c408c40da65fdc8ba0846f7b2948e92a4c6d6b23cc8e4165e428ad95443
- `ort/ort-wasm-simd-threaded.mjs` 30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3
- `ort/ort-wasm-simd-threaded.wasm` 4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d
- `plate/cct_s_v2_global.onnx` 384bbbd2cea3ef54761d3df70822ef3a349ee1a112aeafddbe0e3ba06bc6e47b

The page runs onnxruntime-web on one thread (`numThreads = 1`, no cross-origin isolation needed) and points it at `ort/` (`wasmPaths`), so it
loads nothing from elsewhere. When it cannot start (no WebAssembly SIMD, an old iPhone, out of memory), the page reads plates with Tesseract.js as before.
The page points Tesseract.js at these files (workerPath, corePath, langPath, workerBlobURL: false), so it never uses its default CDN.
The page's Content-Security-Policy allows only its own site. `.gitattributes` here keeps git from changing line endings, so the files stay byte-identical.
