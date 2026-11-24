#pragma once

#include <stddef.h>
#include <stdint.h>

// Stores mono PCM16 samples. The caller serializes access across streams.
template <size_t Capacity>
class PcmRing {
    static_assert(Capacity > 0, "PCM ring capacity must be positive");

public:
    void Write(const int16_t* source, size_t count) noexcept {
        if (count >= Capacity) {
            source += count - Capacity;
            count = Capacity;
            Reset();
        }

        for (size_t index = 0; index < count; ++index) {
            samples_[write_] = source[index];
            write_ = (write_ + 1) % Capacity;
        }

        const size_t free = Capacity - size_;
        if (count > free) {
            read_ = (read_ + (count - free)) % Capacity;
            size_ = Capacity;
        } else {
            size_ += count;
        }
    }

    // Returns the number of queued samples consumed. The rest is silence.
    size_t Read(int16_t* destination, size_t count) noexcept {
        const size_t available = count < size_ ? count : size_;
        for (size_t index = 0; index < available; ++index) {
            destination[index] = samples_[read_];
            read_ = (read_ + 1) % Capacity;
        }
        for (size_t index = available; index < count; ++index) {
            destination[index] = 0;
        }
        size_ -= available;
        return available;
    }

    void Reset() noexcept {
        read_ = 0;
        write_ = 0;
        size_ = 0;
    }

private:
    int16_t samples_[Capacity];
    size_t read_ = 0;
    size_t write_ = 0;
    size_t size_ = 0;
};
