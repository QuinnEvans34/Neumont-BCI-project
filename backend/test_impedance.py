import unittest
from unittest.mock import MagicMock, patch, call

import numpy as np
from fastapi import HTTPException

from backend import impedance as imp, main


def packets():
    data = np.zeros((24, imp.WINDOW))
    n = np.arange(imp.WINDOW)
    data[imp.COUNTER] = n % 256
    data[imp.EEG[2]] = (500 + 73.2 * np.sin(np.pi * n / 4 + .7)
                        + 20 * np.cos(2 * np.pi * 60 * n / 250))
    return data


class ImpedanceTests(unittest.TestCase):
    def test_reading(self):
        board = MagicMock()
        board.config_board.return_value = 'Success: Lead off set for 3$$$'
        board.get_board_data_count.return_value = 800
        board.get_current_board_data.return_value = packets()
        self.assertAlmostEqual(imp.measure(board, 3), 10, delta=.1)
        self.assertEqual(board.config_board.call_args_list, [call('z301Z'), call('z300Z')])
        board.stop_stream.assert_called_once()

    def test_unusable_packets(self):
        for row, value in [(0, 19), (3, np.nan), (3, 187000)]:
            data = packets()
            data[row, 0] = value
            with self.assertRaises(ValueError):
                imp.estimate_kohm(data, 3)
        with self.assertRaises(ValueError):
            imp.estimate_kohm(packets(), 1)

    @patch('backend.impedance.BoardShim')
    def test_timeout_cleanup(self, shim):
        board = shim.return_value
        board.config_board.return_value = 'Success: Lead off set for 3$$$'
        board.get_board_data_count.return_value = 0
        with patch.object(imp.time, 'monotonic', side_effect=[0, 7]):
            with self.assertRaisesRegex(ValueError, 'Timed out'):
                imp.test_channel_impedance('COM1', 3)
        board.stop_stream.assert_called_once()
        board.config_board.assert_called_with('z300Z')
        board.release_session.assert_called_once()

    def test_missing_ack(self):
        board = MagicMock()
        board.config_board.return_value = ''
        with self.assertRaisesRegex(RuntimeError, 'Power-cycle'):
            imp.measure(board, 3)
        board.start_stream.assert_not_called()
        board.config_board.assert_called_with('z300Z')


class IsolationTests(unittest.IsolatedAsyncioTestCase):
    async def test_busy(self):
        with patch.object(main, 'service', main.Service()) as service:
            service.enabled = True
            with self.assertRaises(HTTPException) as error:
                await main.check_impedance(main.ImpedanceRequest(serial_port='COM1', channel=1))
            self.assertEqual(error.exception.status_code, 409)
            service.enabled = False
            service.impedance_task = MagicMock()
            service.impedance_task.done.return_value = False
            with self.assertRaises(HTTPException) as error:
                await main.connect(main.ConnectRequest(source='synthetic'))
            self.assertEqual(error.exception.status_code, 409)
