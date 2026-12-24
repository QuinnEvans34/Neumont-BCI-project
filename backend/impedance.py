"""One isolated Cyton lead-off measurement on the default N input."""
import time

import numpy as np
from brainflow.board_shim import BoardIds, BoardShim, BrainFlowInputParams

CYTON = BoardIds.CYTON_BOARD.value
EEG = BoardShim.get_eeg_channels(CYTON)
COUNTER = BoardShim.get_package_num_channel(CYTON)
WINDOW = 512
SETTLE = 250


def estimate_kohm(data, channel):
    samples = data[EEG[channel - 1], -WINDOW:]
    counters = data[COUNTER, -WINDOW:]
    if len(samples) != WINDOW or not np.all(np.diff(counters) % 256 == 1):
        raise ValueError('Missing Cyton packets. Check the dongle and retry.')
    if not np.isfinite(samples).all() or np.max(np.abs(samples)) >= 185000:
        raise ValueError('Invalid or clipped signal. Check the electrode and reference.')

    # At 250 Hz the ADS1299 lead-off fundamental repeats every eight samples.
    # Compare complex amplitudes across halves to reject transient interference.
    halves = samples.reshape(2, -1)
    tone = np.exp(-2j * np.pi * np.arange(halves.shape[1]) / 8)
    peaks = 2 * (halves @ tone) / halves.shape[1]
    peak_uv = abs(peaks.mean())
    # Peak microvolts / 6 nA gives kΩ, including the Cyton series resistor.
    kohm = peak_uv / 6 - 2.2
    if kohm < 0 or abs(peaks[0] - peaks[1]) > peak_uv * .5:
        raise ValueError('Weak or unstable test tone. Check wiring, stay still and retry.')
    return round(float(kohm), 1)


def lead_off(board, channel, enabled):
    response = board.config_board(f'z{channel}0{int(enabled)}Z')
    if f'Lead off set for {channel}$$$' not in response:
        raise RuntimeError('Cyton did not acknowledge the lead-off command.')


def measure(board, channel):
    try:
        lead_off(board, channel, True)
        board.start_stream()
        try:
            deadline = time.monotonic() + 6
            while board.get_board_data_count() < SETTLE + WINDOW:
                if time.monotonic() >= deadline:
                    raise ValueError('Timed out waiting for Cyton samples.')
                time.sleep(.05)
            data = board.get_current_board_data(WINDOW)
        finally:
            board.stop_stream()
    finally:
        # Trailing binary packets after stop can obscure the first reply.
        for attempt in range(2):
            try:
                lead_off(board, channel, False)
                break
            except Exception as exc:
                if attempt:
                    raise RuntimeError('Cannot confirm test signal is off. Power-cycle the Cyton before continuing.') from exc
    return estimate_kohm(data, channel)


def test_channel_impedance(port, channel):
    params = BrainFlowInputParams()
    params.serial_port = port
    board = BoardShim(CYTON, params)
    board.prepare_session()
    try:
        return measure(board, channel)
    finally:
        board.release_session()
