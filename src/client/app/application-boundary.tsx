import { Component, type ReactNode } from "react";
import { onAppUpdate } from "../platform/updates";
import { StartupError } from "../ui/startup";

export class ApplicationBoundary extends Component<
    { children: ReactNode },
    { failed: boolean }
> {
    override state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    override componentDidCatch() {
        // A failed reader cannot show the update button.
        onAppUpdate(() => window.location.reload());
    }

    override render() {
        if (this.state.failed) {
            return (
                <StartupError
                    message="Reload feedfold to get the latest version."
                    retry={() => window.location.reload()}
                />
            );
        }
        return this.props.children;
    }
}
