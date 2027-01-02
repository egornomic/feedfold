import { z } from "zod";
import { parseHttpUrl } from "../article-links.js";

export const resourceId = z.number().int().positive();
export const httpUrl = z
    .string()
    .trim()
    .min(1)
    .refine(
        (value) => parseHttpUrl(value) !== null,
        "Enter a URL that begins with http:// or https://.",
    );
