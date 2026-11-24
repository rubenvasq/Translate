/**
 * AudioWorkletProcessor que reenvía bloques de audio mono (Float32) al hilo
 * principal. El AudioContext ya resamplea a la frecuencia deseada (16 kHz),
 * así que aquí solo copiamos las muestras del primer canal.
 */
class PcmForwarder extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0]) {
      // Copiamos porque el buffer se reutiliza entre llamadas.
      this.port.postMessage(input[0].slice(0));
    }
    return true;
  }
}

registerProcessor('pcm-forwarder', PcmForwarder);
