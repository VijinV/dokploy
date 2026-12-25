import type { IncomingMessage, ServerResponse } from "node:http";
import { ContainerFilesystemError, validateRequest } from "@dokploy/server";
import { TRPCError } from "@trpc/server";
import {
	FILESYSTEM_SERVICE_TYPES,
	type FilesystemServiceType,
} from "@/server/api/utils/service-filesystem";
import { getQueryParam, sendJson } from "../../http";

const isFilesystemServiceType = (
	value: string | undefined,
): value is FilesystemServiceType =>
	(FILESYSTEM_SERVICE_TYPES as readonly (string | undefined)[]).includes(value);

export const getContainerPathParams = (req: IncomingMessage) => {
	const serviceType = getQueryParam(req, "serviceType");
	const serviceId = getQueryParam(req, "serviceId");
	const containerId = getQueryParam(req, "containerId");
	const path = getQueryParam(req, "path");
	if (
		!isFilesystemServiceType(serviceType) ||
		!serviceId ||
		!containerId ||
		!path
	) {
		return null;
	}
	return { serviceType, serviceId, containerId, path };
};

/** Answers the request and returns null when the caller is not signed in. */
export const authenticate = async (
	req: IncomingMessage,
	res: ServerResponse,
) => {
	const { user, session } = await validateRequest(req);
	if (!user || !session?.activeOrganizationId) {
		sendJson(res, 401, { message: "Unauthorized" });
		return null;
	}
	if (session.signInBlock) {
		sendJson(res, 403, { message: session.signInBlock });
		return null;
	}
	return {
		user,
		session: { ...session, activeOrganizationId: session.activeOrganizationId },
	};
};

const errorStatus = (error: unknown) => {
	if (error instanceof ContainerFilesystemError) {
		if (error.code === "CONTAINER_NOT_FOUND") return 404;
		if (error.code === "FILE_TOO_LARGE") return 413;
		return 400;
	}
	if (error instanceof TRPCError) {
		if (error.code === "NOT_FOUND") return 404;
		if (error.code === "UNAUTHORIZED" || error.code === "FORBIDDEN") return 403;
	}
	return 500;
};

export const sendFilesystemError = (
	res: ServerResponse,
	error: unknown,
	fallback: string,
) => {
	const status = errorStatus(error);
	sendJson(res, status, {
		message:
			status !== 500 && error instanceof Error ? error.message : fallback,
	});
};
