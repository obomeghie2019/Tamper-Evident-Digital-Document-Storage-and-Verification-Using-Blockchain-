// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title DocumentRegistry
/// @notice Blockchain Smart Contract Layer for the Tamper-Proof Digital Document
///         Storage and Verification System. Registers a document's SHA-256 hash
///         and its IPFS content identifier (CID) immutably on-chain, and exposes
///         a public verification function that any party can call to confirm
///         whether a document has been altered since issuance.
contract DocumentRegistry {
    struct DocumentRecord {
        bool exists;
        string ipfsCID;
        address issuer;
        uint256 timestamp;
        string documentType; // e.g. "Certificate", "C of O", "Employment Letter"
    }

    /// @dev hash (SHA-256, stored as bytes32) => document record
    mapping(bytes32 => DocumentRecord) private records;

    /// @dev addresses of Nigerian parastatals / institutions authorized to issue documents
    mapping(address => bool) public authorizedIssuers;

    address public admin;

    event IssuerAuthorized(address indexed issuer);
    event IssuerRevoked(address indexed issuer);
    event DocumentRegistered(
        bytes32 indexed docHash,
        address indexed issuer,
        string ipfsCID,
        string documentType,
        uint256 timestamp
    );

    modifier onlyAdmin() {
        require(msg.sender == admin, "DocumentRegistry: caller is not admin");
        _;
    }

    modifier onlyAuthorizedIssuer() {
        require(
            authorizedIssuers[msg.sender],
            "DocumentRegistry: caller is not an authorized issuer"
        );
        _;
    }

    constructor() {
        admin = msg.sender;
        authorizedIssuers[msg.sender] = true; // deployer is authorized by default
        emit IssuerAuthorized(msg.sender);
    }

    /// @notice Grants a parastatal / institution address permission to register documents.
    function authorizeIssuer(address issuer) external onlyAdmin {
        authorizedIssuers[issuer] = true;
        emit IssuerAuthorized(issuer);
    }

    /// @notice Revokes a previously authorized issuer.
    function revokeIssuer(address issuer) external onlyAdmin {
        authorizedIssuers[issuer] = false;
        emit IssuerRevoked(issuer);
    }

    /// @notice Registers a new document's hash on-chain. Reverts if the hash
    ///         has already been registered (prevents silent overwrite/duplication).
    /// @param docHash SHA-256 hash of the document, as bytes32.
    /// @param ipfsCID Content identifier of the document on IPFS (off-chain storage).
    /// @param documentType Human-readable document category (certificate, C of O, etc.)
    function registerDocument(
        bytes32 docHash,
        string calldata ipfsCID,
        string calldata documentType
    ) external onlyAuthorizedIssuer {
        require(!records[docHash].exists, "DocumentRegistry: document already registered");

        records[docHash] = DocumentRecord({
            exists: true,
            ipfsCID: ipfsCID,
            issuer: msg.sender,
            timestamp: block.timestamp,
            documentType: documentType
        });

        emit DocumentRegistered(docHash, msg.sender, ipfsCID, documentType, block.timestamp);
    }

    /// @notice Verifies whether a given hash corresponds to a registered document.
    /// @dev Publicly callable by anyone — verification does not require authorization,
    ///      only issuance does. This mirrors the transparency principle of the study.
    function verifyDocument(bytes32 docHash)
        external
        view
        returns (
            bool exists,
            address issuer,
            uint256 timestamp,
            string memory ipfsCID,
            string memory documentType
        )
    {
        DocumentRecord memory record = records[docHash];
        return (record.exists, record.issuer, record.timestamp, record.ipfsCID, record.documentType);
    }
}
