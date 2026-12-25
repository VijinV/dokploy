import type { IncomingMessage, ServerResponse } from "node:http";
import {
	getContainerFileDownload,
	pipeContainerFileArchive,
} from "@dokploy/server";
import { getAuthorizedServiceFilesystemContainer } from "@/server/api/utils/service-filesystem";
import { sendJson } from "../../http";
import {
	authenticate,
	getContainerPathParams,
	sendFilesystemError,
} from "./helper";

export default async function handler(
	req: IncomingMessage,
	res: ServerResponse,
) {
	if (req.method !== "GET") {
		res.setHeader("Allow", "GET");
		return sendJson(res, 405, { message: "Method not allowed" });
	}

	const params = getContainerPathParams(req);
	if (!params) {
		return sendJson(res, 400, { message: "Missing download parameters" });
	}

	const ctx = await authenticate(req, res);
	if (!ctx) return;

	try {
		const { container } = await getAuthorizedServiceFilesystemContainer(
			ctx,
			params.serviceType,
			params.serviceId,
			params.containerId,
		);
		const download = await getContainerFileDownload(container, params.path);

		// The container can change between metadata inspection and streaming, so
		// omit Content-Length and let the bounded archive stream use chunked output.
		res.writeHead(200, {
			"Content-Type": "application/octet-stream",
			"Cache-Control": "no-store",
			"Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(download.fileName)}`,
		});

		const abort = () => {
			download.archive.destroy();
		};
		res.once("close", abort);
		try {
			await pipeContainerFileArchive(download.archive, res);
			res.end();
		} finally {
			res.off("close", abort);
		}
	} catch (error) {
		if (res.headersSent) {
			res.destroy(error instanceof Error ? error : undefined);
			return;
		}
		sendFilesystemError(
			res,
			error,
			"Unable to download the selected container file.",
		);
	}
}
