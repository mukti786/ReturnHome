import unittest

from video_utils import format_video_timestamp, iter_sampled_frames, sample_rate_frames


class FakeCapture:
    def __init__(self, frames):
        self.frames = list(frames)
        self.index = 0

    def isOpened(self):
        return self.index < len(self.frames)

    def read(self):
        if self.index >= len(self.frames):
            return False, None
        frame = self.frames[self.index]
        self.index += 1
        return True, frame


class VideoUtilsTests(unittest.TestCase):
    def test_sample_rate_uses_requested_interval(self):
        self.assertEqual(sample_rate_frames(30, 0.5), 15)
        self.assertEqual(sample_rate_frames(25, 2), 50)

    def test_invalid_interval_is_rejected(self):
        with self.assertRaises(ValueError):
            sample_rate_frames(30, 0)

    def test_timestamp_tracks_source_frame_position(self):
        self.assertEqual(format_video_timestamp(1234, 25), "00:00:49.360")
        self.assertEqual(format_video_timestamp(90000, 30), "00:50:00.000")

    def test_sampling_yields_real_frames_at_configured_spacing(self):
        frames = list(iter_sampled_frames(FakeCapture(range(33)), 30, 0.5))
        self.assertEqual([frame_number for frame_number, _ in frames], [0, 15, 30])
        self.assertEqual([frame for _, frame in frames], [0, 15, 30])


if __name__ == "__main__":
    unittest.main()
