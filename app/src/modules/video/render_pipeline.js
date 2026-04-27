// Render pipeline - obalka kolem Three.js WebGLRendereru. Drzi render
// targety a materialy, a exponuje par metod co main loop zavola v poradi:
//
//   1. renderEffectChain(primary, secondary, src, destTarget, audio, time)
//      -> primary shader [-> targetPre -> secondary shader] -> destTarget
//   2. composite(mixValue)
//      -> mix targetA + targetB podle uMix -> targetC
//   3. renderPolish(src, audio, events, time)
//      -> vignette + zoom + grain + event uniforms -> obrazovka
//   4. snapshotHistory()
//      -> zkopiruje targetC do targetHistory pro feedback_trails v dalsim framu
//
// Jeden sdilenty fullscreen quad (PlaneGeometry 2x2 v orto kamere) se pouziva
// pro vsechny passy - jen se mu vzdycky nastavi jiny material.

import * as THREE from 'three';
import { SHADER_VARIANTS } from './config.js';

export class RenderPipeline {
  constructor(renderer, shaderSources, bufferSize) {
    this.renderer = renderer;
    this.scene    = new THREE.Scene();
    this.camera   = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.scene.add(this.quadMesh);

    // 5 render targetu - popis viz hlavicka souboru
    this.targetA       = this.createTarget(bufferSize);
    this.targetB       = this.createTarget(bufferSize);
    this.targetC       = this.createTarget(bufferSize);
    this.targetPre     = this.createTarget(bufferSize);
    this.targetHistory = this.createTarget(bufferSize);

    const resolution = new THREE.Vector3(bufferSize.width, bufferSize.height, 1);

    // jeden material per shader variant - kompilujem vsechny upfront, aby
    // pri prepnuti na jiny shader nebyl GLSL compile stall v hot paths
    this.effectMaterials = SHADER_VARIANTS.map(variant => new THREE.RawShaderMaterial({
      vertexShader:   shaderSources.vertex,
      fragmentShader: shaderSources[variant.name],
      glslVersion:    THREE.GLSL3,
      uniforms: {
        iResolution:    { value: resolution.clone() },
        iChannel0:      { value: null },
        iChannel1:      { value: this.targetHistory.texture },
        uBass:          { value: 0 },
        uMid:           { value: 0 },
        uHigh:          { value: 0 },
        uClipTime:      { value: 0 },
        // dalsi audio features - ne vsechny shadery je pouzivaji, ale nastavuju
        // je globalne at mam jeden setEffectUniforms() a nemusim mit specialni
        // cesty per-shader. Nepouzity uniform v shaderu se proste optimalizuje pryc.
        uFlux:          { value: 0 },  // 0..1, transient energie (spectral flux)
        uCentroid:      { value: 0 },  // 0..1, normalizovana "jasnost" zvuku
        uRms:           { value: 0 },  // 0..1, prumerna hlasitost vsech pasem
      },
    }));

    // mixovaci pass - targetA + targetB podle uMix -> targetC.
    // Pri uMix=0 je to cista kopie iChannel0 (pouzivame i pro snapshotHistory).
    // uTransitionType vybira vzhled prechodu: 0=crossfade, 1=glitch, 2=luma wipe.
    this.copyMaterial = new THREE.RawShaderMaterial({
      vertexShader:   shaderSources.vertex,
      fragmentShader: shaderSources.copy,
      glslVersion:    THREE.GLSL3,
      uniforms: {
        iResolution:     { value: resolution.clone() },
        iChannel0:       { value: this.targetA.texture },
        iChannel1:       { value: this.targetB.texture },
        uMix:            { value: 0 },
        uTransitionType: { value: 0 },
      },
    });

    // finalni polish - vignette, zoom pulse, aberration, grain, beat flash.
    // uIntensity je staticky "razitko" od slideru - meni saturaci a hloubku
    // vignette i kdyz hraje ticho, takze user vidi vizualni odezvu na slider
    // ihned (audio-driven uniformy v shaderech zustavaji sve).
    this.polishMaterial = new THREE.RawShaderMaterial({
      vertexShader:   shaderSources.vertex,
      fragmentShader: shaderSources.polish,
      glslVersion:    THREE.GLSL3,
      uniforms: {
        iResolution: { value: resolution.clone() },
        iChannel0:   { value: this.targetC.texture },
        uBeatFlash:  { value: 0 },
        uZoomPunch:  { value: 0 },
        uBass:       { value: 0 },
        uClipTime:   { value: 0 },
        uIntensity:  { value: 1.0 },
      },
    });
  }

  createTarget(bufferSize) {
    return new THREE.WebGLRenderTarget(bufferSize.width, bufferSize.height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
  }

  setSize(bufferSize) {
    this.renderer.setSize(bufferSize.width, bufferSize.height, false);
    this.targetA.setSize(bufferSize.width, bufferSize.height);
    this.targetB.setSize(bufferSize.width, bufferSize.height);
    this.targetC.setSize(bufferSize.width, bufferSize.height);
    this.targetPre.setSize(bufferSize.width, bufferSize.height);
    this.targetHistory.setSize(bufferSize.width, bufferSize.height);

    const updateRes = (material) =>
      material.uniforms.iResolution.value.set(bufferSize.width, bufferSize.height, 1);
    this.effectMaterials.forEach(updateRes);
    updateRes(this.copyMaterial);
    updateRes(this.polishMaterial);
  }

  // mala interni pomocna - jeden render pass s danym materialem.
  // target=null znamena vykreslit primo na obrazovku.
  drawPass(material, target) {
    this.quadMesh.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  setEffectUniforms(material, sourceTexture, audio, clipTime) {
    material.uniforms.iChannel0.value = sourceTexture;
    material.uniforms.iChannel1.value = this.targetHistory.texture;
    material.uniforms.uBass.value     = audio.bass;
    material.uniforms.uMid.value      = audio.mid;
    material.uniforms.uHigh.value     = audio.high;
    material.uniforms.uClipTime.value = clipTime;
    material.uniforms.uFlux.value     = audio.flux;
    material.uniforms.uCentroid.value = audio.centroid;
    material.uniforms.uRms.value      = audio.rms;
  }

  // primary -> destTarget, nebo primary -> targetPre -> secondary -> destTarget.
  // targetPre je sdileny mezi current a next klipem v ramci framu (sekvencni
  // pouziti, zadny konflikt).
  renderEffectChain(primaryIdx, secondaryIdx, sourceTexture, destTarget, audio, clipTime) {
    const primaryMat = this.effectMaterials[primaryIdx];
    this.setEffectUniforms(primaryMat, sourceTexture, audio, clipTime);

    if (secondaryIdx === null || secondaryIdx === undefined) {
      this.drawPass(primaryMat, destTarget);
      return;
    }

    this.drawPass(primaryMat, this.targetPre);

    const secondaryMat = this.effectMaterials[secondaryIdx];
    this.setEffectUniforms(secondaryMat, this.targetPre.texture, audio, clipTime);
    this.drawPass(secondaryMat, destTarget);
  }

  composite(mixValue, transitionType) {
    this.copyMaterial.uniforms.iChannel0.value       = this.targetA.texture;
    this.copyMaterial.uniforms.iChannel1.value       = this.targetB.texture;
    this.copyMaterial.uniforms.uMix.value            = mixValue;
    this.copyMaterial.uniforms.uTransitionType.value = transitionType;
    this.drawPass(this.copyMaterial, this.targetC);
  }

  renderPolish(sourceTexture, audio, events, clipTime) {
    const u = this.polishMaterial.uniforms;
    u.iChannel0.value  = sourceTexture;
    u.uBeatFlash.value = events.beatFlash;
    u.uZoomPunch.value = events.zoomPunch;
    u.uBass.value      = audio.bass;
    u.uClipTime.value  = clipTime;
    u.uIntensity.value = events.intensity;
    this.drawPass(this.polishMaterial, null);
  }

  // targetC se zkopiruje do targetHistory, aby feedback_trails shader
  // v dalsim framu mohl cist minuly compositovany vystup z iChannel1.
  snapshotHistory() {
    this.copyMaterial.uniforms.iChannel0.value = this.targetC.texture;
    this.copyMaterial.uniforms.uMix.value      = 0;
    this.drawPass(this.copyMaterial, this.targetHistory);
  }
}
