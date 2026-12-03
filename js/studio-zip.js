// A small ZIP writer. Files are stored without compression: a student's site is a few kilobytes,
// and every system can open the result. No DOM here, so the tests run it in Node.

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

function dosTime(date) {
    return {
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
        day: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    };
}

// entries: [{ path, data }] where data is a Uint8Array, or null for a folder (its path ends in "/").
export function zip(entries, date = new Date()) {
    const encoder = new TextEncoder();
    const { time, day } = dosTime(date);
    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const { path, data } of entries) {
        const name = encoder.encode(data ? path : path.replace(/\/?$/, "/"));
        const body = data ?? new Uint8Array();
        const crc = crc32(body);
        const header = (signature, size) => {
            const view = new DataView(new ArrayBuffer(size));
            view.setUint32(0, signature, true);
            return view;
        };

        const local = header(0x04034b50, 30);
        local.setUint16(4, 20, true);          // version needed
        local.setUint16(6, 0x0800, true);      // names are UTF-8
        local.setUint16(8, 0, true);           // stored
        local.setUint16(10, time, true);
        local.setUint16(12, day, true);
        local.setUint32(14, crc, true);
        local.setUint32(18, body.length, true);
        local.setUint32(22, body.length, true);
        local.setUint16(26, name.length, true);
        locals.push(new Uint8Array(local.buffer), name, body);

        const central = header(0x02014b50, 46);
        central.setUint16(4, 20, true);        // made by
        central.setUint16(6, 20, true);
        central.setUint16(8, 0x0800, true);
        central.setUint16(12, time, true);
        central.setUint16(14, day, true);
        central.setUint32(16, crc, true);
        central.setUint32(20, body.length, true);
        central.setUint32(24, body.length, true);
        central.setUint16(28, name.length, true);
        central.setUint32(38, data ? 0 : 0x10, true); // folder attribute
        central.setUint32(42, offset, true);
        centrals.push(new Uint8Array(central.buffer), name);

        offset += 30 + name.length + body.length;
    }

    const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);

    const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

// The bytes of a base64 data: URL, for images the student brought in.
const bytesOf = (dataUrl) => Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (char) => char.charCodeAt(0));

// The project as a ZIP, inside one folder named after it. `fetchAsset(asset)` returns an image's bytes.
export async function zipProject(project, folderName, fetchAsset) {
    const encoder = new TextEncoder();
    const entries = [{ path: `${folderName}/`, data: null }];
    for (const [path, entry] of Object.entries(project.entries).sort(([a], [b]) => a.localeCompare(b))) {
        const full = `${folderName}/${path}`;
        if (entry.type === "folder") entries.push({ path: `${full}/`, data: null });
        else if (entry.type === "file") entries.push({ path: full, data: encoder.encode(entry.text) });
        else entries.push({ path: full, data: entry.data ? bytesOf(entry.data) : await fetchAsset(entry.asset) });
    }
    return zip(entries);
}
