// The Python the PrepFlow export writes for the signal steps. It does the same work as the TypeScript with NumPy and SciPy, so the
// exported script gives the same table: same sessions, same time axis, same rate, same missing-value handling. A test runs this
// code in a real Python and compares it step for step with the browser's result (__tests__/signal/pythonParity.test.ts).

export const SIGNAL_STEP_IDS: readonly string[] = [
  "signal-detrend", "signal-calibrate", "signal-filter", "signal-notch", "signal-smooth", "signal-despike", "signal-envelope", "signal-peaks",
  "signal-magnitude", "signal-resample", "signal-spectrum", "signal-spectrogram", "signal-window-features",
];

export const SIGNAL_PYTHON_RUNTIME = String.raw`

# ---- Signal steps (NumPy / SciPy) -----------------------------------------------------------------------------------------------------------------

def _sig_names(value):
    if value is None:
        return []
    if isinstance(value, str):
        return [value] if value else []
    return [str(v) for v in value if str(v)]


def _sig_num(value, fallback):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if np.isfinite(number) else fallback


def _sig_estimate(t):
    d = np.diff(t)
    d = d[np.isfinite(d) & (d > 0)]
    if len(d) < 2:
        return None, 0.0
    median = float(np.median(d))
    normal = d[d <= 5 * median]
    return float("%.10g" % (1.0 / median)), float(np.std(normal) / median) if len(normal) else 0.0


def _sig_numeric(series):
    return pd.to_numeric(series, errors="coerce").to_numpy(dtype=float)


def _sig_times(series):
    numbers = pd.to_numeric(series, errors="coerce").to_numpy(dtype=float)
    if np.isfinite(numbers).any() or len(series) == 0:
        return numbers
    stamps = pd.to_datetime(series, errors="coerce", utc=True)
    return np.where(stamps.isna(), np.nan, stamps.astype("int64").to_numpy(dtype=float) / 1e9)


def _sig_fill(x):
    good = np.isfinite(x)
    if good.all() or not good.any():
        return x.copy(), 0
    index = np.arange(len(x))
    return np.interp(index, index[good], x[good]), int((~good).sum())


def _sig_prepare(df, params, need_rate=True):
    session_names = _sig_names(params.get("sessionColumn")) or (["session"] if "session" in df.columns else [])
    time_names = _sig_names(params.get("timeColumn")) or (["t"] if "t" in df.columns else [])
    session_name = session_names[0] if session_names else None
    time_name = time_names[0] if time_names else None
    given = _sig_num(params.get("sampleRateHz"), 0.0)
    if session_name and session_name not in df.columns:
        raise ValueError('There is no column "' + session_name + '" for the sessions.')
    if time_name and time_name not in df.columns:
        raise ValueError('There is no column "' + time_name + '" for the time.')
    if not time_name and not given > 0:
        raise ValueError("There is no time column. Choose the column that holds the time in seconds, or give the sample rate in Hz.")
    times = _sig_times(df[time_name]) if time_name else None
    keys = None
    if session_name:
        keys = ["" if (v is None or (isinstance(v, float) and np.isnan(v))) else str(v) for v in df[session_name].tolist()]
    groups = {}
    for i in range(len(df)):
        if times is not None and not np.isfinite(times[i]):
            continue
        groups.setdefault(keys[i] if keys is not None else "", []).append(i)
    sessions, skipped = [], []
    for key, rows in groups.items():
        rows = np.array(rows, dtype=int)
        if times is not None:
            rows = rows[np.lexsort((rows, times[rows]))]
            t = times[rows] - times[rows[0]]
            t0 = float(times[rows[0]])
        else:
            t = np.arange(len(rows)) / given
            t0 = 0.0
        fs = given if given > 0 else None
        jitter = 0.0
        if len(rows) >= 3:
            rate, jitter = _sig_estimate(t)
            if fs is None:
                fs = rate
        if need_rate and fs is None:
            skipped.append((key or "the data") + " (only " + str(len(rows)) + " samples, too few to measure a rate)")
            continue
        sessions.append({"key": key, "rows": rows, "t": t, "t0": t0, "fs": fs, "jitter": jitter})
    return {"sessions": sessions, "session_name": session_name, "time_name": time_name, "skipped": skipped}


def _sig_output_name(df, source, replace, suffix, taken):
    if replace:
        return source
    name = source + suffix
    i = 2
    while name in df.columns or name in taken:
        name = source + suffix + "_" + str(i)
        i += 1
    taken.add(name)
    return name


def _sig_put(df, source, name, values):
    if name in df.columns:
        df[name] = values
    else:
        df.insert(df.columns.get_loc(source) + 1, name, values)


def _sig_apply_sos(sos, x, zero_phase):
    from scipy import signal as sp
    if zero_phase:
        pad = 3 * (2 * sos.shape[0] + 1 - min(int((sos[:, 2] == 0).sum()), int((sos[:, 5] == 0).sum())))
        if len(x) <= pad:
            return None, "only " + str(len(x)) + " samples, and zero-phase filtering needs more than " + str(pad) + ". Left unfiltered."
        return sp.sosfiltfilt(sos, x), None
    return sp.sosfilt(sos, x, zi=sp.sosfilt_zi(sos) * x[0])[0], None


def _sig_process(step_id, x, fs, params):
    from scipy import signal as sp
    from scipy import ndimage
    if step_id == "signal-detrend":
        return sp.detrend(x, type="constant" if params.get("kind") == "constant" else "linear"), None, None
    if step_id == "signal-calibrate":
        if params.get("mode", "gain_offset") == "two_point":
            raw_low, raw_high = _sig_num(params.get("rawLow"), 0.0), _sig_num(params.get("rawHigh"), 1023.0)
            if raw_low == raw_high:
                raise ValueError("The two raw readings must be different.")
            gain = (_sig_num(params.get("refHigh"), 100.0) - _sig_num(params.get("refLow"), 0.0)) / (raw_high - raw_low)
            offset = _sig_num(params.get("refLow"), 0.0) - gain * raw_low
        else:
            gain, offset = _sig_num(params.get("gain"), 1.0), _sig_num(params.get("offset"), 0.0)
        return gain * x + offset, None, None
    if step_id == "signal-filter":
        kind = params.get("kind", "lowpass")
        order = int(_sig_num(params.get("order"), 4))
        if kind in ("bandpass", "bandstop"):
            cut = [_sig_num(params.get("lowCutoffHz"), 5.0), _sig_num(params.get("highCutoffHz"), 20.0)]
        else:
            cut = _sig_num(params.get("cutoffHz"), 10.0)
        sos = sp.butter(order, cut, btype=kind, fs=fs, output="sos")
        y, skip = _sig_apply_sos(sos, x, params.get("zeroPhase", True) is not False)
        return y, None, skip
    if step_id == "signal-notch":
        b, a = sp.iirnotch(_sig_num(params.get("frequencyHz"), 50.0), _sig_num(params.get("quality"), 30.0), fs=fs)
        y, skip = _sig_apply_sos(sp.tf2sos(b, a), x, params.get("zeroPhase", True) is not False)
        return y, None, skip
    if step_id == "signal-smooth":
        method, window = params.get("method", "moving_average"), int(_sig_num(params.get("windowSamples"), 9))
        if method == "median":
            return ndimage.median_filter(x, size=window, mode="nearest"), None, None
        if method == "savgol":
            if len(x) < window:
                return None, None, "only " + str(len(x)) + " samples, fewer than the window of " + str(window) + "."
            return sp.savgol_filter(x, window, int(_sig_num(params.get("polyorder"), 2)), mode="interp"), None, None
        return pd.Series(x).rolling(window, center=True, min_periods=1).mean().to_numpy(), None, None
    if step_id == "signal-despike":
        window, sigmas = int(_sig_num(params.get("windowSamples"), 11)), _sig_num(params.get("sigmas"), 3.0)
        half = max(1, window // 2)
        y, flags = x.copy(), np.zeros(len(x), dtype=bool)
        for i in range(len(x)):
            part = x[max(0, i - half):min(len(x) - 1, i + half) + 1]
            med = float(np.median(part))
            mad = float(np.median(np.abs(part - med))) * 1.4826
            if mad > 0 and abs(x[i] - med) > sigmas * mad:
                y[i], flags[i] = med, True
        return y, flags, None
    if step_id == "signal-envelope":
        if params.get("method", "hilbert") == "rms":
            window = int(_sig_num(params.get("windowSamples"), 25))
            return np.sqrt(np.maximum(0.0, pd.Series(x * x).rolling(window, center=True, min_periods=1).mean().to_numpy())), None, None
        return np.abs(sp.hilbert(x)), None, None
    if step_id == "signal-peaks":
        kwargs = {}
        if params.get("minHeight") is not None and np.isfinite(_sig_num(params.get("minHeight"), np.nan)):
            kwargs["height"] = _sig_num(params.get("minHeight"), 0.0)
        distance = _sig_num(params.get("minDistanceSeconds"), 0.0) * fs
        if distance > 1:
            kwargs["distance"] = distance
        if params.get("minProminence") is not None and np.isfinite(_sig_num(params.get("minProminence"), np.nan)):
            kwargs["prominence"] = _sig_num(params.get("minProminence"), 0.0)
        width = _sig_num(params.get("minWidthSeconds"), 0.0) * fs
        if width > 0:
            kwargs["width"] = width
        found = sp.find_peaks(x, **kwargs)[0]
        flags = np.zeros(len(x), dtype=bool)
        flags[found] = True
        return None, flags, None
    raise NotImplementedError("Unknown signal step: " + step_id)


_SIG_DEFAULT_SUFFIX = {
    "signal-detrend": "_detrended", "signal-calibrate": "_cal", "signal-filter": "_filtered", "signal-notch": "_notched",
    "signal-smooth": "_smooth", "signal-despike": "_clean", "signal-envelope": "_envelope", "signal-peaks": "_peak",
}
_SIG_NEEDS_RATE = {"signal-filter", "signal-notch", "signal-peaks"}
_SIG_FLAG_SUFFIX = {"signal-despike": "_spike", "signal-peaks": "_peak"}


def _sig_channel_step(step_id, df, params):
    channels = _sig_names(params.get("columns"))
    if not channels:
        raise ValueError("Pick at least one channel.")
    for name in channels:
        if name not in df.columns:
            raise ValueError('There is no column "' + name + '".')
    prepared = _sig_prepare(df, params, need_rate=step_id in _SIG_NEEDS_RATE)
    if not prepared["sessions"]:
        raise ValueError("There are no rows with a time to process.")
    replace = params.get("output", "new") == "replace" and step_id != "signal-peaks"
    suffix = params.get("suffix") or _SIG_DEFAULT_SUFFIX[step_id]
    flags_only = step_id == "signal-peaks"
    taken = set()
    notes = []
    for channel in channels:
        values = _sig_numeric(df[channel])
        result = df[channel].astype(object).tolist() if replace else [None] * len(df)
        marks = [None] * len(df)
        for session in prepared["sessions"]:
            rows = session["rows"]
            raw = values[rows]
            missing = ~np.isfinite(raw)
            x, _ = _sig_fill(np.where(np.isfinite(raw), raw, np.nan))
            if not np.isfinite(x).any():
                notes.append(channel + " has no values in " + (session["key"] or "the recording"))
                continue
            y, flags, skip = _sig_process(step_id, x, session["fs"] or 0.0, params)
            if skip:
                notes.append(("Session " + session["key"] if session["key"] else "The recording") + ": " + skip)
                continue
            for k, row in enumerate(rows):
                if y is not None:
                    result[row] = None if missing[k] or not np.isfinite(y[k]) else float(y[k])
                if flags is not None:
                    marks[row] = None if missing[k] else bool(flags[k])
        if not flags_only:
            _sig_put(df, channel, _sig_output_name(df, channel, replace, suffix, taken), result)
        if step_id in _SIG_FLAG_SUFFIX:
            _sig_put(df, channel, _sig_output_name(df, channel, False, _SIG_FLAG_SUFFIX[step_id], taken), marks)
    return df, ["Signal step " + step_id + " applied to " + ", ".join(channels)] + notes


def _sig_rational(ratio, limit=200, tolerance=1e-6):
    if not (ratio > 0 and np.isfinite(ratio)):
        return None
    h0, h1, k0, k1 = 0, 1, 1, 0
    x = ratio
    for _ in range(24):
        a = int(np.floor(x))
        h2, k2 = a * h1 + h0, a * k1 + k0
        if k2 > limit or h2 > limit * 20:
            break
        h0, h1, k0, k1 = h1, h2, k1, k2
        if abs(h1 / k1 - ratio) / ratio < tolerance:
            return h1, k1
        frac = x - a
        if frac < 1e-12:
            break
        x = 1 / frac
    return (h1, k1) if abs(h1 / k1 - ratio) / ratio < tolerance and h1 > 0 else None


def _sig_resample(df, params):
    from scipy import signal as sp
    channels = _sig_names(params.get("columns"))
    if not channels:
        raise ValueError("Pick at least one channel.")
    target = _sig_num(params.get("targetRateHz"), 100.0)
    method = params.get("method", "linear")
    max_gap = _sig_num(params.get("maxGapSeconds"), 0.0)
    prepared = _sig_prepare(df, params, need_rate=method == "polyphase")
    if not prepared["sessions"]:
        raise ValueError("There are no rows with a time to resample.")
    time_name, session_name = prepared["time_name"], prepared["session_name"]
    numeric = {c: _sig_numeric(df[c]) for c in channels}
    blocks = []
    for session in prepared["sessions"]:
        rows, t = session["rows"], session["t"]
        n = len(rows)
        if n < 2:
            continue
        out = {}
        if method == "polyphase":
            ratio = _sig_rational(target / session["fs"])
            if not ratio:
                raise ValueError("The target rate is not a simple ratio of the measured rate. Use the linear method.")
            up, down = ratio
            count = (n * up) // down + (1 if (n * up) % down else 0)
            source = np.minimum(n - 1, np.round(np.arange(count) * down / up).astype(int))
            for c in channels:
                out[c] = sp.resample_poly(_sig_fill(numeric[c][rows])[0], up, down)
        else:
            count = max(1, int(np.floor(t[-1] * target + 1e-9)) + 1)
            grid = np.arange(count) / target
            source = np.zeros(count, dtype=int)
            for i, g in enumerate(grid):
                j = int(np.searchsorted(t, g, side="left"))
                if j <= 0:
                    source[i] = 0
                elif j >= n:
                    source[i] = n - 1
                else:
                    source[i] = j if abs(t[j] - g) <= abs(g - t[j - 1]) else j - 1
            for c in channels:
                raw = numeric[c][rows]
                missing = ~np.isfinite(raw)
                x, _ = _sig_fill(np.where(np.isfinite(raw), raw, np.nan))
                y = np.interp(grid, t, x)
                for i in range(count):
                    j = source[i]
                    if missing[j] and abs(t[j] - grid[i]) < 0.5 / target + 1e-12:
                        y[i] = np.nan
                    elif max_gap > 0:
                        lo = j
                        while lo > 0 and t[lo] > grid[i]:
                            lo -= 1
                        hi = min(n - 1, lo + 1)
                        if t[hi] - t[lo] > max_gap:
                            y[i] = np.nan
                out[c] = y
        blocks.append((session, source, session["t0"] + np.arange(count) / target, out))
    if not blocks:
        raise ValueError("No session has enough samples to resample.")
    data = {}
    for name in df.columns:
        original = df[name].astype(object).tolist()
        values = []
        for session, source, new_t, out in blocks:
            for i in range(len(source)):
                if name == time_name:
                    values.append(float(new_t[i]))
                elif name == "seq" and session_name is not None:
                    values.append(i)
                elif name in out:
                    v = out[name][i]
                    values.append(float(v) if np.isfinite(v) else None)
                else:
                    values.append(original[session["rows"][source[i]]])
        data[name] = values
    return pd.DataFrame(data, columns=list(df.columns)), ["Resampled to " + str(target) + " Hz (" + method + ")"]


def _sig_magnitude(df, params):
    channels = _sig_names(params.get("columns"))
    if len(channels) < 2:
        raise ValueError("Pick at least two channels to combine.")
    name = str(params.get("outputColumn") or "magnitude").strip()
    if not name:
        raise ValueError("Give the new column a name.")
    session_names = _sig_names(params.get("sessionColumn")) or (["session"] if "session" in df.columns else [])
    values = {c: _sig_numeric(df[c]) for c in channels}
    result = np.full(len(df), np.nan)
    keys = df[session_names[0]].astype(object).where(df[session_names[0]].notna(), "").astype(str).tolist() if session_names else [""] * len(df)
    groups = {}
    for i, key in enumerate(keys):
        groups.setdefault(key, []).append(i)
    remove = bool(params.get("removeMean"))
    for rows in groups.values():
        rows = np.array(rows)
        means = []
        for c in channels:
            v = values[c][rows]
            means.append(float(np.mean(v[np.isfinite(v)])) if remove and np.isfinite(v).any() else 0.0)
        total = np.zeros(len(rows))
        ok = np.ones(len(rows), dtype=bool)
        for c, m in zip(channels, means):
            v = values[c][rows]
            ok &= np.isfinite(v)
            total += np.where(np.isfinite(v), (v - m) ** 2, 0.0)
        result[rows] = np.where(ok, np.sqrt(total), np.nan)
    df = df.drop(columns=[name], errors="ignore")
    df[name] = [None if not np.isfinite(v) else float(v) for v in result]
    return df, ["Combined " + ", ".join(channels) + " into " + name]


def _sig_spectrum(df, params, spectrogram=False):
    from scipy import signal as sp
    channels = _sig_names(params.get("columns"))
    if not channels:
        raise ValueError("Pick at least one channel.")
    method = params.get("method", "welch")
    window = params.get("window", "hann")
    window = "boxcar" if window == "rect" else window
    db = params.get("scale", "db" if spectrogram else "linear") == "db"
    prepared = _sig_prepare(df, params)
    if not prepared["sessions"]:
        raise ValueError("There are no rows with a time to analyse.")
    records = []
    for channel in channels:
        values = _sig_numeric(df[channel])
        for session in prepared["sessions"]:
            x, _ = _sig_fill(values[session["rows"]])
            fs = session["fs"]
            limit_param = _sig_num(params.get("maxFrequencyHz"), 0.0)
            limit = min(limit_param, fs / 2) if limit_param > 0 else fs / 2
            if spectrogram:
                seg = int(_sig_num(params.get("segmentSamples"), 128))
                if len(x) < seg or not np.isfinite(x).any():
                    continue
                overlap = min(seg - 1, int(np.floor(seg * _sig_num(params.get("overlap"), 0.75))))
                f, tt, sxx = sp.spectrogram(x, fs=fs, window=window, nperseg=seg, noverlap=overlap, detrend="constant", scaling="density", mode="psd")
                for fi in range(len(tt)):
                    for k in range(len(f)):
                        if f[k] > limit + 1e-9:
                            break
                        p = sxx[k, fi]
                        records.append((session["key"], channel, float(tt[fi]), float(f[k]), float(10 * np.log10(max(p, 1e-20))) if db else float(p)))
                continue
            if len(x) < 8 or not np.isfinite(x).any():
                continue
            if method == "amplitude":
                n = len(x)
                win = sp.get_window(window, n, fftbins=True)
                seg = (x - x.mean()) * win
                spectrum = np.fft.rfft(seg)
                bins = n // 2 + 1
                power = np.abs(spectrum) * np.array([1 if (k == 0 or (n % 2 == 0 and k == bins - 1)) else 2 for k in range(bins)]) / win.sum()
                f = np.arange(bins) * fs / n
            else:
                nperseg = min(int(_sig_num(params.get("segmentSamples"), 256)), len(x))
                f, power = sp.welch(x, fs=fs, window=window, nperseg=nperseg, noverlap=int(np.floor(nperseg * _sig_num(params.get("overlap"), 0.5))), detrend="constant", scaling="density")
            for k in range(len(f)):
                if f[k] > limit + 1e-9:
                    break
                v = float(power[k])
                records.append((session["key"], channel, float(f[k]), (20 if method == "amplitude" else 10) * float(np.log10(max(v, 1e-20))) if db else v))
    has_session = prepared["session_name"] is not None
    if spectrogram:
        cols = (["session"] if has_session else []) + ["channel", "time_s", "frequency_hz", "power_db" if db else "power"]
        rows = [(r if has_session else r[1:]) for r in records]
    else:
        value_name = ("amplitude" if method == "amplitude" else "power") + ("_db" if db else "")
        cols = (["session"] if has_session else []) + ["channel", "frequency_hz", value_name]
        rows = [(r if has_session else r[1:]) for r in records]
    return pd.DataFrame(rows, columns=cols), ["Spectrum computed"]


def _sig_features(x, fs, features, bands):
    from scipy import signal as sp
    n = len(x)
    out = {}
    mean = float(np.mean(x)) if n else 0.0
    d = x - mean
    m2, m3, m4 = float(np.mean(d ** 2)), float(np.mean(d ** 3)), float(np.mean(d ** 4))
    std = m2 ** 0.5
    want = set(features)
    if "mean" in want: out["mean"] = mean
    if "std" in want: out["std"] = std
    if "min" in want: out["min"] = float(x.min())
    if "max" in want: out["max"] = float(x.max())
    if "range" in want: out["range"] = float(x.max() - x.min())
    if "rms" in want: out["rms"] = float(np.sqrt(np.mean(x ** 2)))
    if "median" in want: out["median"] = float(np.median(x))
    if "iqr" in want: out["iqr"] = float(np.percentile(x, 75) - np.percentile(x, 25))
    if "skew" in want: out["skew"] = m3 / m2 ** 1.5 if m2 > 0 else 0.0
    if "kurtosis" in want: out["kurtosis"] = m4 / (m2 * m2) - 3 if m2 > 0 else 0.0
    if "zero_crossings" in want: out["zero_crossings"] = float(np.sum((d[1:] < 0) != (d[:-1] < 0)))
    if "mean_abs_change" in want: out["mean_abs_change"] = float(np.mean(np.abs(np.diff(x)))) if n > 1 else 0.0
    if "slope" in want:
        t = np.arange(n) - (n - 1) / 2
        den = float(np.sum(t ** 2))
        out["slope"] = float(np.sum(t * d) / den) if den else 0.0
    if "peak_count" in want: out["peak_count"] = float(len(sp.find_peaks(x, prominence=0.5 * std)[0])) if n >= 3 else 0.0
    needs_spectrum = bool(want & {"dominant_frequency", "spectral_centroid", "spectral_entropy", "total_power"}) or bands
    if needs_spectrum:
        if n < 4:
            for f in ("dominant_frequency", "spectral_centroid", "spectral_entropy", "total_power"):
                if f in want: out[f] = np.nan
            for a, b in bands:
                out["power_" + _sig_band_name(a) + "_" + _sig_band_name(b)] = np.nan
        else:
            win = sp.get_window("hann", n, fftbins=True)
            spectrum = np.fft.rfft(d * win)
            bins = n // 2 + 1
            amp = np.abs(spectrum) * np.array([1 if (k == 0 or (n % 2 == 0 and k == bins - 1)) else 2 for k in range(bins)]) / win.sum()
            freqs = np.arange(bins) * fs / n
            if "dominant_frequency" in want: out["dominant_frequency"] = float(freqs[1 + int(np.argmax(amp[1:]))]) if bins > 1 else 0.0
            total = float(amp[1:].sum())
            if "spectral_centroid" in want: out["spectral_centroid"] = float((amp[1:] * freqs[1:]).sum() / total) if total > 0 else 0.0
            if "spectral_entropy" in want:
                if total > 0 and bins - 1 > 1:
                    p = amp[1:] / total
                    p = p[p > 0]
                    out["spectral_entropy"] = float(-(p * np.log2(p)).sum() / np.log2(bins - 1))
                else:
                    out["spectral_entropy"] = 0.0
            if "total_power" in want or bands:
                f, psd = sp.periodogram(x, fs, window="hann", detrend="constant", scaling="density")
                df_ = f[1] - f[0] if len(f) > 1 else 0.0
                if "total_power" in want: out["total_power"] = float(np.sum(psd * df_))
                for a, b in bands:
                    out["power_" + _sig_band_name(a) + "_" + _sig_band_name(b)] = float(np.sum(psd[(f >= a) & (f < b)] * df_))
    return out


def _sig_band_name(value):
    text = repr(float(value))
    return text[:-2] if text.endswith(".0") else text


def _sig_bands(source):
    import re
    bands = []
    for part in [s.strip() for s in re.split(r"[,;]+", str(source or "")) if s.strip()]:
        m = re.match(r"^(\d*\.?\d+)\s*(?:-|to)\s*(\d*\.?\d+)$", part)
        if not m:
            raise ValueError('"' + part + '" is not a band. Write bands like 0.5-3, 3-8 (Hz).')
        lo, hi = float(m.group(1)), float(m.group(2))
        if not lo < hi:
            raise ValueError("The band " + part + " must start below where it ends.")
        bands.append((lo, hi))
    return bands


def _sig_window_features(df, params):
    channels = _sig_names(params.get("columns"))
    if not channels:
        raise ValueError("Pick at least one channel.")
    features = [f for f in _sig_names(params.get("features")) if f]
    bands = _sig_bands(params.get("bands"))
    prepared = _sig_prepare(df, params)
    if not prepared["sessions"]:
        raise ValueError("There are no rows with a time to cut into windows.")
    label_names = _sig_names(params.get("labelColumn")) or (["label"] if "label" in df.columns else [])
    label_name = label_names[0] if label_names else None
    rule = params.get("labelRule", "majority")
    only_labeled = bool(params.get("onlyLabeled"))
    min_cov = _sig_num(params.get("minCoverage"), 0.8)
    window_s, hop_s = _sig_num(params.get("windowSeconds"), 2.0), _sig_num(params.get("hopSeconds"), 1.0)
    numeric = {c: _sig_numeric(df[c]) for c in channels}
    labels = df[label_name].astype(object).tolist() if label_name else None
    feature_keys = []
    for c in channels:
        feature_keys += [(c, f, c + "_" + f) for f in features]
        feature_keys += [(c, "power_" + _sig_band_name(a) + "_" + _sig_band_name(b), c + "_power_" + _sig_band_name(a) + "_" + _sig_band_name(b)) for a, b in bands]
    rows_out = []
    for session in prepared["sessions"]:
        fs, rows = session["fs"], session["rows"]
        size, hop, n = max(2, int(round(window_s * fs))), max(1, int(round(hop_s * fs))), len(rows)
        if n < size:
            continue
        filled = {c: _sig_fill(numeric[c][rows])[0] for c in channels}
        start = 0
        while start + size <= n:
            end = start + size
            present = sum(1 for k in range(start, end) if all(np.isfinite(numeric[c][rows[k]]) for c in channels))
            if present / size < min_cov:
                start += hop
                continue
            label = None
            if labels is not None:
                counts, last = {}, None
                for k in range(start, end):
                    v = labels[rows[k]]
                    if v is None or (isinstance(v, float) and np.isnan(v)) or v == "":
                        continue
                    counts[str(v)] = counts.get(str(v), 0) + 1
                    last = str(v)
                if rule == "drop_mixed" and (len(counts) > 1 or (len(counts) == 1 and sum(counts.values()) < size)):
                    start += hop
                    continue
                if rule == "last":
                    label = last
                elif counts:
                    label = sorted(counts.items(), key=lambda kv: -kv[1])[0][0]
            if only_labeled and label is None:
                start += hop
                continue
            record = {"session": session["key"], "window_start": session["t0"] + float(session["t"][start]), "window_end": session["t0"] + float(session["t"][end - 1]), "samples": present}
            if label_name:
                record["label"] = label
            for c in channels:
                computed = _sig_features(filled[c][start:end], fs, features, bands)
                for channel, key, column in feature_keys:
                    if channel == c:
                        value = computed.get(key, np.nan)
                        record[column] = float(value) if np.isfinite(value) else None
            rows_out.append(record)
            start += hop
    columns = (["session"] if prepared["session_name"] is not None else []) + ["window_start", "window_end", "samples"] + (["label"] if label_name else []) + [k[2] for k in feature_keys]
    return pd.DataFrame(rows_out, columns=columns), [str(len(rows_out)) + " windows"]


def _signal_step(step_id, df, params):
    if step_id in _SIG_DEFAULT_SUFFIX:
        return _sig_channel_step(step_id, df, params)
    if step_id == "signal-magnitude":
        return _sig_magnitude(df, params)
    if step_id == "signal-resample":
        return _sig_resample(df, params)
    if step_id == "signal-spectrum":
        return _sig_spectrum(df, params)
    if step_id == "signal-spectrogram":
        return _sig_spectrum(df, params, spectrogram=True)
    if step_id == "signal-window-features":
        return _sig_window_features(df, params)
    raise NotImplementedError("Unknown signal step: " + step_id)
`;
