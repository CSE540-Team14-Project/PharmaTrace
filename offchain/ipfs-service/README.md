# IPFS certificate service
Owner: Deep.

Hashes a certificate (keccak256, the `certificateHash` stored on-chain) and pins the file to IPFS via Pinata when `PINATA_JWT` is set in `.env`. Without a JWT it still prints the hash, so the rest of the flow works offline.

```bash
node offchain/ipfs-service/upload.js offchain/ipfs-service/samples/insulin-coa.txt
node offchain/ipfs-service/upload.js <file> --verify 0x<certificateHash>   # tamper check
```

Status: hashing and verify work; Pinata pinning is coded but not yet tested with a team JWT.
