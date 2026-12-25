import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pack } from "tar-stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	validateRequest: vi.fn(),
	authorize: vi.fn(),
	getDownload: vi.fn(),
}));

vi.mock("@/server/api/utils/service-filesystem", () => ({
	FILESYSTEM_SERVICE_TYPES: ["application", "compose"],
	getAuthorizedServiceFilesystemContainer: mocks.authorize,
}));

vi.mock("@dokploy/server/utils/servers/remote-docker", () => ({
	getRemoteDocker: vi.fn(),
}));

vi.mock("@dokploy/server", async () => {
	const { ContainerFilesystemError, pipeContainerFileArchive } = await import(
		"@dokploy/server/services/container-filesystem"
	);
	return {
		ContainerFilesystemError,
		pipeContainerFileArchive,
		validateRequest: mocks.validateRequest,
		getContainerFileDownload: mocks.getDownload,
	};
});

const { ContainerFilesystemError } = await import(
	"@dokploy/server/services/container-filesystem"
);
const { default: handler } = await import(
	"@/server/routes/filesystem/download"
);

const download = async (
	params: Record<string, string> = {},
	method = "GET",
) => {
	const server = createServer((req, res) => void handler(req, res));
	await new Promise<void>((resolve) => server.listen(0, resolve));
	try {
		const { port } = server.address() as AddressInfo;
		const query = new URLSearchParams({
			serviceType: "application",
			serviceId: "app-1",
			containerId: "a".repeat(64),
			path: "/app/résumé.txt",
			...params,
		});
		const response = await fetch(
			`http://127.0.0.1:${port}/api/filesystem/download?${query}`,
			{ method },
		);
		return { response, body: await response.text() };
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
};

describe("GET /api/filesystem/download", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.validateRequest.mockResolvedValue({
			user: { id: "user-1" },
			session: { activeOrganizationId: "org-1" },
		});
		mocks.authorize.mockResolvedValue({ container: {} });
	});

	it("streams the file out of the container archive as an attachment", async () => {
		const archive = pack();
		archive.entry({ name: "résumé.txt" }, "file contents");
		archive.finalize();
		mocks.getDownload.mockResolvedValue({
			archive: Readable.from(archive),
			fileName: "résumé.txt",
		});

		const { response, body } = await download();

		expect(response.status).toBe(200);
		expect(body).toBe("file contents");
		expect(response.headers.get("content-disposition")).toBe(
			`attachment; filename*=UTF-8''${encodeURIComponent("résumé.txt")}`,
		);
		expect(mocks.authorize).toHaveBeenCalledWith(
			expect.anything(),
			"application",
			"app-1",
			"a".repeat(64),
		);
	});

	it("rejects anonymous requests before resolving the container", async () => {
		mocks.validateRequest.mockResolvedValue({ user: null, session: null });

		expect((await download()).response.status).toBe(401);
		expect(mocks.authorize).not.toHaveBeenCalled();
	});

	it.each([
		["CONTAINER_NOT_FOUND", 404],
		["FILE_TOO_LARGE", 413],
		["RESTRICTED_PATH", 400],
	] as const)("maps %s to %i", async (code, status) => {
		mocks.getDownload.mockRejectedValue(
			new ContainerFilesystemError(code, "nope"),
		);

		const { response, body } = await download();
		expect(response.status).toBe(status);
		expect(JSON.parse(body)).toEqual({ message: "nope" });
	});

	it("does not expose unexpected error details", async () => {
		mocks.getDownload.mockRejectedValue(new Error("ssh key for 10.0.0.1"));

		const { response, body } = await download();
		expect(response.status).toBe(500);
		expect(body).not.toContain("10.0.0.1");
	});

	it("rejects invalid parameters and methods", async () => {
		expect((await download({ serviceType: "nope" })).response.status).toBe(400);
		expect((await download({}, "POST")).response.status).toBe(405);
	});
});
