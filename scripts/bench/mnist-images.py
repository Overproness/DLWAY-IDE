# The image dataset of the training benchmark (scripts/bench/train-engines.mjs with the "Simple CNN (MNIST)" template):
# MNIST's training files turned into a zip of 28 x 28 PNGs in folders 0 to 9, which the Data Hub imports as one image
# dataset labelled by folder. Standard library only.
#
#   Download train-images-idx3-ubyte.gz and train-labels-idx1-ubyte.gz (for example from
#   https://ossci-datasets.s3.amazonaws.com/mnist/, PyTorch's copy), then:
#   python -I scripts/bench/mnist-images.py train-images-idx3-ubyte.gz train-labels-idx1-ubyte.gz 10000 mnist10k.zip
import gzip
import struct
import sys
import zipfile
import zlib


def png(raw, width, height):
    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    lines = b"".join(b"\x00" + raw[y * width:(y + 1) * width] for y in range(height))
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)  # 8-bit greyscale
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(lines, 9)) + chunk(b"IEND", b"")


def main(images_path, labels_path, count, out):
    with gzip.open(images_path) as f:
        magic, n, rows, cols = struct.unpack(">IIII", f.read(16))
        if magic != 2051:
            raise SystemExit(f"{images_path} is not an MNIST image file")
        pixels = f.read(n * rows * cols)
    with gzip.open(labels_path) as f:
        magic, m = struct.unpack(">II", f.read(8))
        if magic != 2049 or m != n:
            raise SystemExit(f"{labels_path} is not the label file of {images_path}")
        labels = f.read(m)
    size = rows * cols
    kept = min(count, n)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
        for i in range(kept):
            z.writestr(f"{labels[i]}/{i:05d}.png", png(pixels[i * size:(i + 1) * size], cols, rows))
    print(f"{kept} images of {rows}x{cols} -> {out}")


if __name__ == "__main__":
    if len(sys.argv) != 5:
        raise SystemExit("usage: mnist-images.py <images.gz> <labels.gz> <count> <out.zip>")
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4])
