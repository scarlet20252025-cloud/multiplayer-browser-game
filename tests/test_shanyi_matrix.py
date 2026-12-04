"""SWF MATRIX 解码的回归测试：平移是整数 twips，缩放/旋转才是 FIXED16.16。

背景见 docs/SHANYI_NATIVE_REA.md：把平移当 FIXED16.16 会让所有摆放对象挤在
原点（实测 640 个对象 |tx| < 0.09 px）。这里用合成字节把两种读法钉死，
不依赖任何私有素材。
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))

from rea_shanyi import read_matrix, read_rect  # noqa: E402


class BitWriter:
    def __init__(self):
        self.bits = []

    def write(self, value, nbits):
        for i in range(nbits - 1, -1, -1):
            self.bits.append((value >> i) & 1)
        return self

    def write_signed(self, value, nbits):
        if value < 0:
            value += 1 << nbits
        return self.write(value, nbits)

    def align(self):
        while len(self.bits) % 8:
            self.bits.append(0)
        return self

    def bytes(self):
        out = bytearray()
        for i in range(0, len(self.bits), 8):
            byte = 0
            for bit in self.bits[i:i + 8]:
                byte = (byte << 1) | bit
            out.append(byte)
        return bytes(out)


def build_matrix(scale=None, rotate=None, translate=(0, 0), translate_bits=16):
    w = BitWriter()
    if scale is None:
        w.write(0, 1)
    else:
        w.write(1, 1)
        raw = [(int(round(v * 65536))) for v in scale]
        nbits = max(1, max(v.bit_length() for v in raw) + 1)
        w.write(nbits, 5)
        w.write_signed(raw[0], nbits)
        w.write_signed(raw[1], nbits)
    if rotate is None:
        w.write(0, 1)
    else:
        w.write(1, 1)
        raw = [int(round(v * 65536)) for v in rotate]
        nbits = max(1, max(abs(v).bit_length() for v in raw) + 1)
        w.write(nbits, 5)
        w.write_signed(raw[0], nbits)
        w.write_signed(raw[1], nbits)
    w.write(translate_bits, 5)
    w.write_signed(translate[0], translate_bits)
    w.write_signed(translate[1], translate_bits)
    w.align()
    return w.bytes()


class MatrixDecodeTest(unittest.TestCase):
    def test_identity_matrix_is_one_byte(self):
        matrix, used = read_matrix(b'\x00', 0)
        self.assertEqual(used, 1)
        self.assertEqual((matrix['scaleX'], matrix['scaleY']), (1.0, 1.0))
        self.assertEqual((matrix['x'], matrix['y']), (0.0, 0.0))

    def test_translate_is_integer_twips_not_fixed(self):
        # 典型 14 位平移：14 位的 FIXED16.16 只能表示 0，必须是整数 twips
        data = build_matrix(translate=(8119, -3742), translate_bits=14)
        matrix, _ = read_matrix(data, 0)
        self.assertEqual(matrix['x'], 8119.0)
        self.assertEqual(matrix['y'], -3742.0)
        # 换回 FIXED16.16 读法只剩 0.x，一眼就知道不对
        self.assertGreater(abs(matrix['x']), 1.0)

    def test_scale_and_rotate_stay_fixed16_16(self):
        data = build_matrix(scale=(32.0, 1.0), translate=(0, 0), translate_bits=16)
        matrix, _ = read_matrix(data, 0)
        self.assertAlmostEqual(matrix['scaleX'], 32.0, places=3)
        self.assertAlmostEqual(matrix['scaleY'], 1.0, places=3)

        data = build_matrix(rotate=(0.0, 12.0), translate=(0, 0), translate_bits=16)
        matrix, _ = read_matrix(data, 0)
        self.assertAlmostEqual(matrix['rotate0'], 0.0, places=3)
        self.assertAlmostEqual(matrix['rotate1'], 12.0, places=3)

    def test_matrix_is_byte_aligned(self):
        data = build_matrix(translate=(406, -187), translate_bits=14)
        self.assertEqual(len(data), (len(data) // 1))
        matrix, used = read_matrix(data, 0)
        self.assertEqual(used, len(data))
        self.assertEqual((matrix['x'], matrix['y']), (406.0, -187.0))


class RectDecodeTest(unittest.TestCase):
    def test_rect_twips(self):
        # nbits=10，四个值 -500/500/-500/500，正好是 79 号方块的 RECT
        w = BitWriter().write(10, 5)
        for v in (-500, 500, -500, 500):
            w.write_signed(v, 10)
        w.align()
        bounds, used = read_rect(w.bytes(), 0)
        self.assertEqual(used, 6)
        self.assertEqual((bounds['width'], bounds['height']), (1000, 1000))


if __name__ == '__main__':
    unittest.main()
