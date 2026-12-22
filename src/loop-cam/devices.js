// Adds a "Loop camera" to the page's camera list. Meet doesn't ask for the camera again when
// you turn it off and on, but it does when you pick another camera from its menu, so picking
// this one is what switches to the loop, and picking the real camera switches back.
//
// Patched on MediaDevices.prototype, so it works even if the page looks the functions up again.

export const LOOP_DEVICE_ID = "loop-camera";
const LOOP_LABEL = "Loop camera";

// Pass-through so the fake device looks like any other camera to code that checks instanceof
// or calls getCapabilities().
const fakeDeviceInfo = (settings) => {
    const info = Object.create(InputDeviceInfo.prototype);
    const fields = { deviceId: LOOP_DEVICE_ID, groupId: LOOP_DEVICE_ID, kind: "videoinput", label: LOOP_LABEL };
    for (const [key, value] of Object.entries(fields)) Object.defineProperty(info, key, { value, enumerable: true });
    info.getCapabilities = () => ({
        deviceId: LOOP_DEVICE_ID,
        groupId: LOOP_DEVICE_ID,
        width: { min: 1, max: settings.width },
        height: { min: 1, max: settings.height },
        frameRate: { min: 1, max: settings.frameRate },
        facingMode: [],
    });
    info.toJSON = () => ({ ...fields });
    return info;
};

// deviceId can be a string, an array of them, or { exact | ideal: either }.
const asksForLoop = (video) => {
    if (!video || typeof video !== "object") return false;
    const wanted = video.deviceId?.exact ?? video.deviceId?.ideal ?? video.deviceId;
    return [wanted].flat().includes(LOOP_DEVICE_ID);
};

// Makes the generated track describe itself as the loop camera, the way a real one would.
const dressTrack = (track, settings) => {
    Object.defineProperty(track, "label", { value: LOOP_LABEL });
    const extra = { deviceId: LOOP_DEVICE_ID, groupId: LOOP_DEVICE_ID, ...settings };
    const getSettings = track.getSettings.bind(track);
    track.getSettings = () => ({ ...getSettings(), ...extra });
    track.getCapabilities = () => fakeDeviceInfo(settings).getCapabilities();
    return track;
};

/**
 * getSource(): the player to take frames from, or null while there's no clip (then the device
 * isn't listed). Returns the original getUserMedia, for recording from the real camera.
 */
export const installLoopDevice = (getSource) => {
    const proto = MediaDevices.prototype;
    const originalGetUserMedia = proto.getUserMedia;
    const originalEnumerate = proto.enumerateDevices;

    proto.enumerateDevices = async function enumerateDevices() {
        const devices = await originalEnumerate.call(this);
        const source = getSource();
        return source ? [...devices, fakeDeviceInfo(source.settings)] : devices;
    };

    proto.getUserMedia = async function getUserMedia(constraints = {}) {
        const source = getSource();
        if (!source || !asksForLoop(constraints.video)) return originalGetUserMedia.call(this, constraints);
        const audio = constraints.audio ? await originalGetUserMedia.call(this, { audio: constraints.audio }) : null;
        const video = dressTrack(source.createTrack(), source.settings);
        return new MediaStream([...(audio?.getAudioTracks() ?? []), video]);
    };

    return (constraints) => originalGetUserMedia.call(navigator.mediaDevices, constraints);
};

// Tells the page its device list changed, so Meet refreshes its camera menu.
export const announceDeviceChange = () => navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
