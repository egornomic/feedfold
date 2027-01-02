import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { KeyRound, LoaderCircle, X } from "lucide-react";
import {
    type FormEvent,
    type SubmitEvent,
    useCallback,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { PASSWORD_MAX_LENGTH } from "../../../shared/auth";
import { api } from "../../api/api";
import { ApiError, errorMessage } from "../../api/api-contract";
import { DialogError, Modal, useDialog } from "../../ui/dialog";
import { type AnimationOrigin, triggerCenter } from "../../ui/motion";

export const passkeysQuery = queryOptions({
    queryKey: ["passkeys"],
    queryFn: api.passkeys,
    staleTime: 0,
    gcTime: 0,
});

export const accountMutationKey = ["account"];

export function useCredentialChange() {
    const client = useQueryClient();
    return {
        mutationKey: accountMutationKey,
        // A different device can change the other sign-in methods at any time.
        onSettled: () =>
            client.invalidateQueries({ queryKey: passkeysQuery.queryKey }),
    };
}

export type SensitiveAction = <T>(
    action: () => Promise<T>,
    origin: AnimationOrigin | undefined,
) => Promise<T>;

export function submitOrigin(event: SubmitEvent<HTMLFormElement>) {
    const { submitter } = event.nativeEvent;
    return submitter ? triggerCenter(submitter) : undefined;
}

interface StepUpRequest {
    operationId: string;
    resolve: () => void;
    reject: (reason: unknown) => void;
    hasPassword: boolean;
    hasPasskey: boolean;
}

type StepUpState =
    | { phase: "idle" }
    | { phase: "asking"; request: StepUpRequest; error: string | null }
    | { phase: "checking"; request: StepUpRequest };

export function useSensitiveAction() {
    const queryClient = useQueryClient();
    const [stepUp, setStepUp] = useState<StepUpState>({ phase: "idle" });
    const [stepUpPassword, setStepUpPassword] = useState("");
    const stepUpDialog = useDialog(() => cancelStepUp(), { autoOpen: false });
    const stepUpPasswordRef = useRef<HTMLInputElement>(null);
    const request = stepUp.phase === "idle" ? null : stepUp.request;
    const checking = stepUp.phase === "checking";
    const stepUpError = stepUp.phase === "asking" ? stepUp.error : null;

    // A verification prompt belongs to the panel that requested it. Back
    // can remove the panel before the server replies or while the prompt is open.
    const pending = useRef<AbortController | null>(null);
    useLayoutEffect(() => () => pending.current?.abort(), []);

    const runSensitive = useCallback<SensitiveAction>(
        async <T,>(
            action: () => Promise<T>,
            origin: AnimationOrigin | undefined,
        ) => {
            const controller = new AbortController();
            pending.current = controller;
            const { signal } = controller;
            try {
                return await action();
            } catch (caught) {
                if (
                    !(caught instanceof ApiError) ||
                    caught.code !== "RECENT_AUTH_REQUIRED" ||
                    !caught.operationId
                ) {
                    throw caught;
                }
                const { operationId } = caught;
                signal.throwIfAborted();
                const credentials = await queryClient.fetchQuery(passkeysQuery);
                signal.throwIfAborted();
                setStepUpPassword("");
                await new Promise<void>((resolve, reject) => {
                    signal.addEventListener("abort", () =>
                        reject(signal.reason),
                    );
                    setStepUp({
                        phase: "asking",
                        request: {
                            operationId,
                            resolve,
                            reject,
                            hasPassword: credentials.hasPassword,
                            hasPasskey: credentials.passkeys.length > 0,
                        },
                        error: null,
                    });
                    stepUpDialog.open(origin);
                });
                return action();
            } finally {
                pending.current = null;
            }
        },
        [stepUpDialog.open, queryClient.fetchQuery],
    );

    const finishStepUp = async (
        authenticate: (request: StepUpRequest) => Promise<void>,
    ) => {
        if (stepUp.phase !== "asking") {
            return;
        }
        const { request } = stepUp;
        setStepUp({ phase: "checking", request });
        try {
            await authenticate(request);
            request.resolve();
            setStepUp({ phase: "idle" });
            setStepUpPassword("");
            stepUpDialog.close();
        } catch (caught) {
            setStepUp({
                phase: "asking",
                request,
                error: errorMessage(caught),
            });
        }
    };

    const authenticateWithPassword = async (event: FormEvent) => {
        event.preventDefault();
        if (!stepUpPassword) {
            return;
        }
        await finishStepUp((request) =>
            api.stepUpPassword(request.operationId, stepUpPassword),
        );
    };

    const authenticateWithPasskey = () =>
        finishStepUp((request) => api.stepUpPasskey(request.operationId));

    const cancelStepUp = () => {
        if (stepUp.phase !== "asking") {
            return;
        }
        stepUp.request.reject(
            new DOMException("Authentication was cancelled.", "AbortError"),
        );
        setStepUp({ phase: "idle" });
        setStepUpPassword("");
        stepUpDialog.close();
    };

    return {
        runSensitive,
        authenticationDialog: (
            <Modal
                dialog={stepUpDialog}
                initialFocus={stepUpPasswordRef}
                className="management-dialog passkey-dialog"
                aria-labelledby="step-up-dialog-title"
                dismissible={!checking}
            >
                <form
                    onSubmit={(event) => void authenticateWithPassword(event)}
                >
                    <header className="management-dialog-heading">
                        <span className="dialog-icon" aria-hidden="true">
                            <KeyRound size={16} />
                        </span>
                        <div>
                            <h2 id="step-up-dialog-title">
                                Authenticate to continue
                            </h2>
                        </div>
                        <button
                            className="icon-button"
                            type="button"
                            disabled={checking}
                            onClick={cancelStepUp}
                            aria-label="Close authentication"
                        >
                            <X aria-hidden="true" size={18} />
                        </button>
                    </header>
                    <div className="management-dialog-body passkey-dialog-body">
                        {request?.hasPassword ? (
                            <label
                                className="passkey-dialog-field"
                                htmlFor="step-up-password"
                            >
                                <span>Password</span>
                                <input
                                    ref={stepUpPasswordRef}
                                    id="step-up-password"
                                    type="password"
                                    autoComplete="current-password"
                                    value={stepUpPassword}
                                    maxLength={PASSWORD_MAX_LENGTH}
                                    required
                                    disabled={checking}
                                    onChange={(event) => {
                                        setStepUpPassword(event.target.value);
                                        setStepUp((current) =>
                                            current.phase === "asking"
                                                ? { ...current, error: null }
                                                : current,
                                        );
                                    }}
                                />
                            </label>
                        ) : null}
                        {request?.hasPasskey ? (
                            <button
                                className="secondary-button"
                                type="button"
                                disabled={checking}
                                onClick={() => void authenticateWithPasskey()}
                            >
                                <KeyRound aria-hidden="true" size={15} />
                                Use a passkey
                            </button>
                        ) : null}
                        {stepUpError ? (
                            <DialogError message={stepUpError} />
                        ) : null}
                    </div>
                    <footer className="management-dialog-footer">
                        <span />
                        <div>
                            <button
                                className="secondary-button"
                                type="button"
                                disabled={checking}
                                onClick={cancelStepUp}
                            >
                                Cancel
                            </button>
                            {request?.hasPassword ? (
                                <button
                                    className="primary-button"
                                    type="submit"
                                    disabled={checking || !stepUpPassword}
                                >
                                    {checking ? (
                                        <LoaderCircle
                                            className="spin"
                                            aria-hidden="true"
                                            size={15}
                                        />
                                    ) : null}
                                    Continue
                                </button>
                            ) : null}
                        </div>
                    </footer>
                </form>
            </Modal>
        ),
    };
}
