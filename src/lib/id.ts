import { customAlphabet } from "nanoid";

const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export const createId = customAlphabet(alphabet, 24);
export const createClientToken = customAlphabet(alphabet, 32);
