// Ring buffer for the tempo_scrub shader. We hold N downsampled snapshots
// of the current clip and the shader reaches "back in time", so the video
// dances forward and backward in sync with the bass. Downsample to 480x270
// because 24 frames at full 1080p would eat ~190 MB of memory.
//
// API:
//   write(sourceCanvas) - write snapshot, advance head
//   read(offset)        - return the texture offset frames before the newest
//   reset()             - on clip switch so the new clip does not see old frames
//   fill                - how many frames we have stored (0..size)
//
// "newest frame" is head-1, because head points to where we will write NEXT.

import * as THREE from 'three';

export class ScrubRing {
  constructor(size, width, height) {
    this.size   = size;
    this.width  = width;
    this.height = height;
    this.head   = 0;
    this.fill   = 0;
    this.ctxs     = [];
    this.textures = [];

    // Build N canvases + N CanvasTextures upfront so we have them ready.
    for (let slotIndex = 0; slotIndex < size; slotIndex++) {
      const slotCanvas = document.createElement('canvas');
      slotCanvas.width  = width;
      slotCanvas.height = height;
      this.ctxs.push(slotCanvas.getContext('2d'));

      const slotTexture = new THREE.CanvasTexture(slotCanvas);
      slotTexture.minFilter = THREE.LinearFilter;
      slotTexture.magFilter = THREE.LinearFilter;
      this.textures.push(slotTexture);
    }
  }

  write(sourceCanvas) {
    this.ctxs[this.head].drawImage(sourceCanvas, 0, 0, this.width, this.height);
    this.textures[this.head].needsUpdate = true;
    this.head = (this.head + 1) % this.size;
    if (this.fill < this.size) this.fill++;
  }

  read(offset) {
    // newest is head-1, step offset frames further back from there
    const readIdx = (this.head - 1 - offset + this.size) % this.size;
    return this.textures[readIdx];
  }

  reset() {
    this.head = 0;
    this.fill = 0;
  }
}
