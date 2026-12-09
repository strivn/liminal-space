// Hosts that send a published PDF as a download
export const PDF_RELAY_HOSTS: readonly string[] = [
	"raw.githubusercontent.com",
	"www.frontiersin.org",
	"journals.plos.org",
	"www.engineegroup.com",
	"s-rsa.com",
];

export function isRelayPdfUrl(url: unknown): boolean {
	if (typeof url !== "string") {
		return false;
	}
	const address = URL.parse(url);
	return (
		address !== null &&
		address.protocol === "https:" &&
		address.username === "" &&
		address.password === "" &&
		address.port === "" &&
		PDF_RELAY_HOSTS.includes(address.hostname)
	);
}
