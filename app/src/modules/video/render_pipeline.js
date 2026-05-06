// Render pipeline. Wrapper around Three.js WebGLRenderer. Holds render
// targets and materials, and exposes a few methods the main loop calls
// in this order:
//
//   1. renderEffectChain(primary, secondary, src, destTarget, audio, time)
//      -> primary shader [-> targetPre -> secondary shader] -> destTarget
//   2. composite(mixValue)
//      -> mix targetA + targetB by uMix -> targetC
//   3. renderPolish(src, audio, events, time)
//      -> vignette + zoom + grain + event uniforms -> screen
//   4. snapshotHistory()
//      -> copy targetC into targetHistory for feedback_trails next frame
//
// One shared fullscreen quad (PlaneGeometry 2x2 in an ortho camera) is
// used for all passes, only the material gets swapped each pass.

import * as THREE from 'three';
import { SHADER_VARIANTS } from './config.js';

export class RenderPipeline {
  constructor(renderer, shaderSources, bufferSize) {
    this.renderer = renderer;
    this.scene    = new THREE.Scene();
    this.camera   = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.scene.add(this.quadMesh);

    // 5 render targets, see the file header for the role of each
    this.targetA       = this.createTarget(bufferSize);
    this.targetB       = this.createTarget(bufferSize);
    this.targetC       = this.createTarget(bufferSize);
    this.targetPre     = this.createTarget(bufferSize);
    this.targetHistory = this.createTarget(bufferSize);

    const resolution = new THREE.Vector3(bufferSize.width, bufferSize.height, 1);

    // one material per shader variant. Compile them all upfront so a
    // shader switch does not stall on GLSL compile in a hot path.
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
        // Extra audio features. Not every shader uses them, but we set
        // them globally so we have a single setEffectUniforms() instead
        // of per-shader paths. An unused uniform just gets optimised away.
        uFlux:          { value: 0 },  // 0..1, transient energy (spectral flux)
        uCentroid:      { value: 0 },  // 0..1, normalised "brightness" of sound
        uLoudness:      { value: 0 },  // 0..1, average loudness across all bands
      },
    }));

    // Mix pass. targetA + targetB by uMix -> targetC.
    // With uMix=0 it is a clean copy of iChannel0 (also used for snapshotHistory).
    // uTransitionType picks the look: 0=crossfade, 1=glitch, 2=luma wipe.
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

    // Final polish: vignette, zoom pulse, aberration, grain, beat flash.
    // uIntensity is the static "stamp" from the slider. It changes
    // saturation and vignette depth even on silence so the user sees
    // a visual change as soon as they move the slider (audio-driven
    // uniforms inside other shaders keep doing their own thing).
    this.polishMaterial = new THREE.RawShaderMaterial({
      vertexShader:   shaderSources.vertex,
      fragmentShader: shaderSources.polish,
      glslVersion:    THREE.GLSL3,
      uniforms: {
        iResolution:  { value: resolution.clone() },
        iChannel0:    { value: this.targetC.texture },
        uBeatFlash:   { value: 0 },
        uZoomPunch:   { value: 0 },
        uBass:        { value: 0 },
        uClipTime:    { value: 0 },
        uIntensity:   { value: 1.0 },
        // 0 = silence, 1 = music playing. Used to damp brightness breathing
        // and similar live-feeling things when nothing is happening.
        uActiveBlend: { value: 1.0 },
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

  // small internal helper: one render pass with the given material.
  // target=null means draw straight to the screen.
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
    material.uniforms.uLoudness.value = audio.loudness;
  }

  // primary -> destTarget, or primary -> targetPre -> secondary -> destTarget.
  // targetPre is shared between current and next clip within a single frame
  // (sequential use, no conflict).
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
    u.iChannel0.value    = sourceTexture;
    u.uBeatFlash.value   = events.beatFlash;
    u.uZoomPunch.value   = events.zoomPunch;
    u.uBass.value        = audio.bass;
    u.uClipTime.value    = clipTime;
    u.uIntensity.value   = events.intensity;
    u.uActiveBlend.value = events.activeBlend;
    this.drawPass(this.polishMaterial, null);
  }

  // Copy targetC into targetHistory so the feedback_trails shader can read
  // last frame's composited output via iChannel1 next frame.
  snapshotHistory() {
    this.copyMaterial.uniforms.iChannel0.value = this.targetC.texture;
    this.copyMaterial.uniforms.uMix.value      = 0;
    this.drawPass(this.copyMaterial, this.targetHistory);
  }
}
