import { errorCodes, type FastifyInstance } from "fastify";
import { applicationError } from "../application-error.js";
import { ApplicationApiError, InvalidRequestError } from "../errors.js";

// Parser errors can include the submitted content. Only send our own messages.
function requestBodyError(error: unknown) {
    if (error instanceof errorCodes.FST_ERR_CTP_BODY_TOO_LARGE) {
        return new ApplicationApiError(
            413,
            "The request is too large. Send a smaller file.",
        );
    }
    if (error instanceof errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE) {
        return new ApplicationApiError(415, "Send the request as JSON.");
    }
    if (
        error instanceof errorCodes.FST_ERR_CTP_EMPTY_JSON_BODY ||
        error instanceof errorCodes.FST_ERR_CTP_INVALID_JSON_BODY
    ) {
        return new InvalidRequestError("The request must contain valid JSON.");
    }
    return null;
}

export function registerRequestErrors(app: FastifyInstance) {
    app.setErrorHandler((error, request, reply) => {
        const known = requestBodyError(error) ?? applicationError(error);
        if (known) {
            reply.code(known.status).send({
                error: known.message,
                ...(known.code ? { code: known.code } : {}),
            });
            return;
        }
        request.log.error(
            { event: "request_handler_failed" },
            "request handler failed",
        );
        reply.code(500).send({
            error: "The server could not complete the request. Try again.",
        });
    });
}
