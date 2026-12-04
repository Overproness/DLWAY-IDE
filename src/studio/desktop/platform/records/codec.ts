// A database value as text, and back, giving what a structured clone would: JSON alone loses dates, undefined,
// binary data and more. Values that belong to the running page (file handles) cannot be kept.

/** The value holds something that only means anything in this page; the row is not saved. */
export class Unstorable extends Error {}

const TAG = '$t';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const TYPED = ['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'DataView'] as const;

const kind = (value: unknown) => Object.prototype.toString.call(value).slice(8, -1);

function toBase64(bytes: Uint8Array): string {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
    const raw = atob(text);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
}

async function pack(value: unknown, seen: Set<object>): Promise<Json> {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
    if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? value : { [TAG]: 'num', v: Object.is(value, -0) ? '-0' : String(value) };
    if (value === undefined) return { [TAG]: 'undef' };
    if (typeof value === 'bigint') return { [TAG]: 'big', v: value.toString() };
    if (typeof value !== 'object') throw new Unstorable(`a ${typeof value} cannot be saved`);
    const type = kind(value);
    if (type === 'Date') return { [TAG]: 'date', v: (value as Date).getTime() };
    if (type === 'RegExp') return { [TAG]: 'regex', v: (value as RegExp).source, f: (value as RegExp).flags };
    if (type === 'ArrayBuffer') return { [TAG]: 'buffer', v: toBase64(new Uint8Array(value as ArrayBuffer)) };
    if ((TYPED as readonly string[]).includes(type)) {
        const view = value as ArrayBufferView;
        return { [TAG]: 'view', c: type, v: toBase64(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)) };
    }
    if (type === 'Blob' || type === 'File') {
        const blob = value as File;
        const packed: Json = { [TAG]: type === 'File' ? 'file' : 'blob', m: blob.type, v: toBase64(new Uint8Array(await blob.arrayBuffer())) };
        if (type === 'File') Object.assign(packed, { n: blob.name, d: blob.lastModified });
        return packed;
    }
    if (type.startsWith('FileSystem')) throw new Unstorable('a file handle cannot be saved');
    if (seen.has(value)) throw new Unstorable('a value that contains itself cannot be saved');
    seen.add(value);
    try {
        if (Array.isArray(value)) {
            const items: Json[] = [];
            for (let i = 0; i < value.length; i++) items.push(await pack(value[i], seen));
            return items;
        }
        if (type === 'Map') {
            const entries: Json[] = [];
            for (const [k, v] of value as Map<unknown, unknown>) entries.push([await pack(k, seen), await pack(v, seen)]);
            return { [TAG]: 'map', v: entries };
        }
        if (type === 'Set') {
            const items: Json[] = [];
            for (const item of value as Set<unknown>) items.push(await pack(item, seen));
            return { [TAG]: 'set', v: items };
        }
        const entries: [string, Json][] = [];
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) entries.push([k, await pack(v, seen)]);
        // An object that happens to use the tag key is wrapped, so it is not read back as something else.
        return Object.prototype.hasOwnProperty.call(value, TAG) ? { [TAG]: 'object', v: entries } : Object.fromEntries(entries);
    } finally {
        seen.delete(value);
    }
}

function unpack(value: Json): unknown {
    if (Array.isArray(value)) return value.map(unpack);
    if (value === null || typeof value !== 'object') return value;
    const tag = value[TAG];
    if (typeof tag !== 'string') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unpack(v)]));
    const v = value.v as Json;
    switch (tag) {
        case 'undef':
            return undefined;
        case 'num':
            return v === '-0' ? -0 : Number(v);
        case 'big':
            return BigInt(v as string);
        case 'date':
            return new Date(v as number);
        case 'regex':
            return new RegExp(v as string, value.f as string);
        case 'buffer':
            return fromBase64(v as string).buffer;
        case 'view': {
            const bytes = fromBase64(v as string);
            const name = value.c as (typeof TYPED)[number];
            if (name === 'DataView') return new DataView(bytes.buffer);
            const View = (globalThis as unknown as Record<string, new (buffer: ArrayBuffer) => unknown>)[name];
            return new View(bytes.buffer);
        }
        case 'blob':
            return new Blob([fromBase64(v as string)], { type: value.m as string });
        case 'file':
            return new File([fromBase64(v as string)], value.n as string, { type: value.m as string, lastModified: value.d as number });
        case 'map':
            return new Map((v as Json[]).map((entry) => (entry as Json[]).map(unpack) as [unknown, unknown]));
        case 'set':
            return new Set((v as Json[]).map(unpack));
        case 'object':
            return Object.fromEntries((v as [string, Json][]).map(([k, x]) => [k, unpack(x)]));
        default:
            throw new Error(`Unknown saved value kind: ${tag}`);
    }
}

export async function encode(value: unknown): Promise<string> {
    return JSON.stringify(await pack(value, new Set()));
}

export function decode(text: string): unknown {
    return unpack(JSON.parse(text) as Json);
}

/** A quick 53-bit hash (cyrb53): to see whether a row changed, not for security. */
export function hash(text: string): string {
    let a = 0xdeadbeef;
    let b = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        a = Math.imul(a ^ code, 2654435761);
        b = Math.imul(b ^ code, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return `${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}.${text.length.toString(36)}`;
}
