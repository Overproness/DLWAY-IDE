// The developer switch for the native analytics (docs/native-port README, rule 3: the web's own code stays reachable for comparison).
//
//   localStorage['dlway.native.text']   = 'off'   the text steps run in the page (textKernels.ts)
//   localStorage['dlway.native.vision'] = 'off'   the picture steps run in the page (visionKernels.ts)
//
// Set it in the DevTools console of the Studio frame (or the IDE window: the two share their storage), then run the step again. A worker has no
// storage, so there the switch reads as on.

/** Whether the native path for this kind of step is turned off. */
export function nativeOff(kind: 'text' | 'vision'): boolean {
    try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(`dlway.native.${kind}`) === 'off';
    } catch {
        return false;
    }
}
