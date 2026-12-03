// make_wheelhouse.py: the file that lets a design's Python packages travel to a computer with no internet (module plan M14, §3.3, "Wheelhouse for native runs"). It is written beside
// `requirements.txt` in every exported design. Run on a computer that has the internet, it downloads the wheels (never a source distribution, which would run a build script) for the computer
// that will train, into a folder; the folder is copied across, and `pip install --no-index --find-links` installs from it.

export const WHEELHOUSE_FILE = "make_wheelhouse.py";

export const MAKE_WHEELHOUSE_PY = `"""Downloads the wheels this design needs into a folder, so a computer with no internet can install them.

Run it on a computer that has the internet, for the computer that will run the design:

    python make_wheelhouse.py                                  # for this computer
    python make_wheelhouse.py --platform win_amd64 --python-version 3.11
    python make_wheelhouse.py --torch-index https://download.pytorch.org/whl/cu126   # a CUDA build of torch

Then copy the folder it makes (wheelhouse/) to the other computer and, there, from the project folder:

    python -m pip install --no-index --find-links wheelhouse -r dlway/designs/<design>/pytorch/requirements.txt

Only wheels are downloaded (--only-binary=:all:), never a source distribution: a source distribution runs a build script on the computer that installs it. A package that has no wheel for
the platform asked for makes pip stop and say which, and nothing half-made is left to be mistaken for a complete wheelhouse. Add --dry-run to see the command without running it.
"""
import argparse
import os
import shlex
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def command(args):
    requirements = args.requirements or os.path.join(HERE, "requirements.txt")
    out = [sys.executable, "-m", "pip", "download", "-r", requirements, "-d", args.dest, "--only-binary=:all:"]
    if args.platform:
        # downloading for another platform: pip needs every constraint stated, and cannot resolve dependencies it cannot inspect
        out += ["--platform", args.platform, "--implementation", "cp"]
        if args.python_version:
            out += ["--python-version", args.python_version, "--abi", "cp" + args.python_version.replace(".", "")]
    elif args.python_version:
        out += ["--python-version", args.python_version]
    if args.torch_index:
        out += ["--extra-index-url", args.torch_index]
    return out


def main():
    parser = argparse.ArgumentParser(description="Download this design's wheels into a folder for a computer with no internet.")
    parser.add_argument("--dest", default="wheelhouse", help="the folder to fill (default: wheelhouse)")
    parser.add_argument("--requirements", help="a requirements file (default: requirements.txt beside this script)")
    parser.add_argument("--platform", help="the platform the wheels are for, e.g. win_amd64, manylinux2014_x86_64, macosx_11_0_arm64 (default: this computer's)")
    parser.add_argument("--python-version", help="the Python the wheels are for, e.g. 3.11 (default: this one)")
    parser.add_argument("--torch-index", help="an extra package index, e.g. https://download.pytorch.org/whl/cu126 for a CUDA build of torch")
    parser.add_argument("--dry-run", action="store_true", help="print the command and stop")
    args = parser.parse_args()
    if args.platform and not args.python_version:
        parser.error("--platform needs --python-version: a wheel is for one Python")
    built = command(args)
    print(" ".join(shlex.quote(part) for part in built))
    if args.dry_run:
        return 0
    os.makedirs(args.dest, exist_ok=True)
    result = subprocess.run(built)
    if result.returncode == 0:
        count = len([name for name in os.listdir(args.dest) if name.endswith(".whl")])
        print("")
        print("%d wheel(s) in %s. Copy that folder to the other computer, then:" % (count, args.dest))
        print("  python -m pip install --no-index --find-links %s -r %s" % (args.dest, os.path.join("dlway", "designs", "<design>", "pytorch", "requirements.txt")))
    return result.returncode


if __name__ == "__main__":
    sys.exit(main())
`;
