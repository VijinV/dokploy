import type { IncomingMessage, ServerResponse } from "node:http";
import {
	ContainerFilesystemError,
	MAX_FILE_UPLOAD_BYTES,
	uploadFileToContainerDirectory,
} from "@dokploy/server";
import { audit } from "@/server/api/utils/audit";
import { getAuthorizedServiceFilesystemContainer } from "@/server/api/utils/service-filesystem";
import { getQueryParam, sendJson } from "../../http";
import {
	authenticate,
	getContainerPathParams,
	sendFilesystemError,
} from "./helper";

const readUpload = (req: IncomingMessage, maxBytes: number): Promise<Buffer> =>
	new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		let rejected = false;

		req.on("data", (chunk: Buffer) => {
			if (rejected) return;
			total += chunk.length;
			if (total > maxBytes) {
				rejected = true;
				chunks.length = 0;
				// req shares its socket with res, so destroying it here would drop
				// the connection before the 413 reaches the client. Pausing stops
				// the read; the handler destroys req once the response is flushed.
				req.pause();
				reject(
					new ContainerFilesystemError(
						"FILE_TOO_LARGE",
						`Uploads are limited to ${Math.floor(maxBytes / (1024 * 1024))}MB.`,
					),
				);
				return;
			}
			chunks.push(chunk);
		});
		req.once("end", () => resolve(Buffer.concat(chunks)));
		req.once("error", reject);
	});

export default async function handler(
	req: IncomingMessage,
	res: ServerResponse,
) {
	if (req.method !== "POST") {
		res.setHeader("Allow", "POST");
		return sendJson(res, 405, { message: "Method not allowed" });
	}

	const params = getContainerPathParams(req);
	const fileName = getQueryParam(req, "fileName");
	if (!params || !fileName) {
		return sendJson(res, 400, { message: "Missing upload parameters" });
	}

	const ctx = await authenticate(req, res);
	if (!ctx) return;

	try {
		const { container } = await getAuthorizedServiceFilesystemContainer(
			ctx,
			params.serviceType,
			params.serviceId,
			params.containerId,
			["read", "write"],
		);

		const entry = await uploadFileToContainerDirectory(
			container,
			params.path,
			fileName,
			await readUpload(req, MAX_FILE_UPLOAD_BYTES),
		);

		await audit(
			{ ...ctx, req },
			{
				action: "update",
				resourceType: "docker",
				resourceId: params.containerId,
				resourceName: params.containerId,
				metadata: {
					type: "uploadFile",
					file: fileName,
					destinationPath: params.path,
				},
			},
		);

		sendJson(res, 200, { entry });
	} catch (error) {
		if (
			error instanceof ContainerFilesystemError &&
			error.code === "FILE_TOO_LARGE"
		) {
			res.setHeader("Connection", "close");
			res.once("finish", () => req.destroy());
		}
		sendFilesystemError(
			res,
			error,
			"Unable to upload the file to the container.",
		);
	}
}
