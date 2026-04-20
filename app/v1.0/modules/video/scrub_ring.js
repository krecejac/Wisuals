// Ring buffer pro tempo_scrub shader. Drzime N downsamplovanych snapshotu
// current klipu a shader si sahne "zpetne v case" - tim padem video tanci
// dopredu/dozadu synchronne s basem. Downsample na 480x270 protoze 24 framu
// v plnym 1080p by zralo ~190 MB pameti.
//
// API:
//   write(sourceCanvas) - zapise snapshot, posune head
//   read(offset)        - vrati texturu offset framu zpet od nejnovejsiho
//   reset()             - po prepnuti klipu at novy klip nevidi stare framy
//   fill                - kolik framu mame ulozenych (0..size)
//
// Pocitam "newest frame" jako head-1, protoze head ukazuje kam zapiseme PRISTE.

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

    // vytvorime N canvasu + N CanvasTextur, at to mame pripravene predem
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
    // newest je head-1, jdeme offset framu dal nazpet
    const readIdx = (this.head - 1 - offset + this.size) % this.size;
    return this.textures[readIdx];
  }

  reset() {
    this.head = 0;
    this.fill = 0;
  }
}
