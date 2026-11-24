#pragma once

//
// Puente PCM acotado entre el endpoint de render «Traductor de Voz · Enviar»
// y el endpoint de captura «Traductor de Voz · Micrófono».
//
// Formato fijo de la etapa 2: PCM16 mono a 48 kHz (2 bytes por muestra).
// El búfer se asigna dentro del adaptador (pool no paginado) y se protege con
// un KSPIN_LOCK porque UpdatePosition() puede ejecutarse en DISPATCH_LEVEL.
//
// Política:
//   - Overflow: se descartan las muestras más antiguas para no aumentar la
//     latencia. Se contabiliza en m_OverflowCount.
//   - Underrun: la captura rellena con silencio. Se contabiliza en
//     m_UnderrunCount.
//   - Reset: al detener cualquiera de los dos flujos puenteados y al iniciar
//     el adaptador, para que un flujo nuevo nunca herede audio viejo.
//

#include <wdm.h>

#define TVPCM_SAMPLE_RATE_HZ        48000
#define TVPCM_CHANNELS              1
#define TVPCM_BITS_PER_SAMPLE       16
#define TVPCM_BYTES_PER_SAMPLE      2
#define TVPCM_AVG_BYTES_PER_SEC     96000
#define TVPCM_BUFFER_MS             100
#define TVPCM_BUFFER_BYTES          ((ULONG)(TVPCM_SAMPLE_RATE_HZ * TVPCM_BUFFER_MS / 1000) * TVPCM_BYTES_PER_SAMPLE)

static_assert(TVPCM_BUFFER_BYTES > 0, "PCM bridge buffer must not be empty");
static_assert((TVPCM_BUFFER_BYTES % TVPCM_BYTES_PER_SAMPLE) == 0, "PCM bridge buffer must hold whole samples");

class PcmBridge final
{
public:
    PcmBridge()
    {
        KeInitializeSpinLock(&m_Lock);
        Reset();
    }

    // Acepta PCM16 mono a 48 kHz, tanto WAVE_FORMAT_PCM como
    // WAVE_FORMAT_EXTENSIBLE con KSDATAFORMAT_SUBTYPE_PCM.
    static BOOLEAN IsFormatSupported(_In_ const WAVEFORMATEX* Format)
    {
        if (Format == NULL)
        {
            return FALSE;
        }

        if (Format->wFormatTag != WAVE_FORMAT_PCM &&
            Format->wFormatTag != WAVE_FORMAT_EXTENSIBLE)
        {
            return FALSE;
        }

        if (Format->nChannels != TVPCM_CHANNELS ||
            Format->nSamplesPerSec != TVPCM_SAMPLE_RATE_HZ ||
            Format->wBitsPerSample != TVPCM_BITS_PER_SAMPLE ||
            Format->nBlockAlign != TVPCM_BYTES_PER_SAMPLE ||
            Format->nAvgBytesPerSec != TVPCM_AVG_BYTES_PER_SEC)
        {
            return FALSE;
        }

        if (Format->wFormatTag == WAVE_FORMAT_EXTENSIBLE)
        {
            if (Format->cbSize < sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX))
            {
                return FALSE;
            }

            const WAVEFORMATEXTENSIBLE* extensible =
                reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(Format);
            if (!IsEqualGUIDAligned(extensible->SubFormat, KSDATAFORMAT_SUBTYPE_PCM))
            {
                return FALSE;
            }
        }

        return TRUE;
    }

    // Descarta todo lo pendiente. Llamar desde PASSIVE_LEVEL o DISPATCH_LEVEL.
    void Reset()
    {
        KIRQL oldIrql;
        KeAcquireSpinLock(&m_Lock, &oldIrql);
        m_Read = 0;
        m_Write = 0;
        m_Size = 0;
        KeReleaseSpinLock(&m_Lock, oldIrql);
    }

    // El render escribe el DMA recién reproducido en el búfer compartido.
    void Write(_In_reads_bytes_(ByteCount) const BYTE* Data, _In_ ULONG ByteCount)
    {
        if (Data == NULL || ByteCount == 0)
        {
            return;
        }

        KIRQL oldIrql;
        KeAcquireSpinLock(&m_Lock, &oldIrql);

        if (ByteCount >= TVPCM_BUFFER_BYTES)
        {
            // Un bloque completo o mayor: solo importa la parte más reciente.
            Data += ByteCount - TVPCM_BUFFER_BYTES;
            ByteCount = TVPCM_BUFFER_BYTES;
            m_Read = 0;
            m_Write = 0;
            m_Size = 0;
            ++m_OverflowCount;
        }
        else if (ByteCount > TVPCM_BUFFER_BYTES - m_Size)
        {
            // Drop-oldest: avanzar la lectura para mantener la latencia acotada.
            const ULONG drop = ByteCount - (TVPCM_BUFFER_BYTES - m_Size);
            m_Read = (m_Read + drop) % TVPCM_BUFFER_BYTES;
            m_Size -= drop;
            ++m_OverflowCount;
        }

        const ULONG first = (ByteCount < TVPCM_BUFFER_BYTES - m_Write)
            ? ByteCount
            : TVPCM_BUFFER_BYTES - m_Write;
        RtlCopyMemory(m_Bytes + m_Write, Data, first);
        if (ByteCount > first)
        {
            RtlCopyMemory(m_Bytes, Data + first, ByteCount - first);
        }

        m_Write = (m_Write + ByteCount) % TVPCM_BUFFER_BYTES;
        m_Size += ByteCount;

        KeReleaseSpinLock(&m_Lock, oldIrql);
    }

    // La captura lee del búfer compartido; lo que falte sale como silencio.
    void Read(_Out_writes_bytes_(ByteCount) BYTE* Data, _In_ ULONG ByteCount)
    {
        if (Data == NULL || ByteCount == 0)
        {
            return;
        }

        KIRQL oldIrql;
        KeAcquireSpinLock(&m_Lock, &oldIrql);

        const ULONG available = (ByteCount < m_Size) ? ByteCount : m_Size;
        if (available < ByteCount)
        {
            ++m_UnderrunCount;
        }

        const ULONG first = (available < TVPCM_BUFFER_BYTES - m_Read)
            ? available
            : TVPCM_BUFFER_BYTES - m_Read;
        RtlCopyMemory(Data, m_Bytes + m_Read, first);
        if (available > first)
        {
            RtlCopyMemory(Data + first, m_Bytes, available - first);
        }

        if (ByteCount > available)
        {
            RtlZeroMemory(Data + available, ByteCount - available);
        }

        m_Read = (m_Read + available) % TVPCM_BUFFER_BYTES;
        m_Size -= available;

        KeReleaseSpinLock(&m_Lock, oldIrql);
    }

    ULONG GetOverflowCount() const { return m_OverflowCount; }
    ULONG GetUnderrunCount() const { return m_UnderrunCount; }
    ULONG GetQueuedBytes()
    {
        KIRQL oldIrql;
        KeAcquireSpinLock(&m_Lock, &oldIrql);
        const ULONG queued = m_Size;
        KeReleaseSpinLock(&m_Lock, oldIrql);
        return queued;
    }

private:
    KSPIN_LOCK  m_Lock;
    BYTE        m_Bytes[TVPCM_BUFFER_BYTES];
    ULONG       m_Read = 0;
    ULONG       m_Write = 0;
    ULONG       m_Size = 0;
    ULONG       m_OverflowCount = 0;
    ULONG       m_UnderrunCount = 0;
};
