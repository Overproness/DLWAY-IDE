/**
 * What an image costs a request, for reserving budget before the reply says. The providers charge
 * differently (a tile count, a pixel count) and the largest page image sent to be read is about two
 * thousand pixels on its long side, so this is a ceiling for that, not a measurement. Lives apart from
 * the provider transport so the browser can use it without importing server code.
 */
export const IMAGE_TOKEN_RESERVE = 3000;
