#!/bin/bash
set -e

# Windows path, written in Git-Bash style (C:\... -> /c/...)
PROJECT_DIR="/c/Users/HP/Desktop/tamperproof-docsys"
cd "$PROJECT_DIR"

# ---------------------------------------------------------------------------
# Kill whatever is actually bound to a port, by PID — more reliable on
# Windows/Git Bash than `pkill -f`, which often can't see processes started
# in a previous terminal session.
# ---------------------------------------------------------------------------
kill_port() {
  local port="$1"
  local pids
  pids=$(netstat -ano | grep -E ":${port}[[:space:]]" | grep -i LISTENING | awk '{print $NF}' | sort -u)
  for pid in $pids; do
    if [ -n "$pid" ] && [ "$pid" != "0" ]; then
      echo "   killing stale process on :$port (PID $pid)"
      taskkill //PID "$pid" //F 2>/dev/null || true
    fi
  done
}

echo "== Cleaning up any processes left over from a previous run =="
kill_port 8545
kill_port 4000
pkill -f "hardhat node" 2>/dev/null || true
pkill -f "server/index.js" 2>/dev/null || true
sleep 1

if [ ! -d "$PROJECT_DIR/node_modules/ethers" ]; then
  echo "== Installing npm dependencies (first run / after moving the project) =="
  npm install
fi

echo "== Starting local Hardhat blockchain node =="
npx hardhat node > "$PROJECT_DIR/hardhat_node.log" 2>&1 &
HARDHAT_PID=$!

echo "== Waiting for Hardhat node to accept connections on :8545 =="
READY=0
for i in $(seq 1 60); do
  if curl -s -o /dev/null -X POST \
      -H "Content-Type: application/json" \
      --data '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' \
      http://127.0.0.1:8545; then
    READY=1
    break
  fi
  sleep 1
done

if [ "$READY" -ne 1 ]; then
  echo "!! Hardhat node did not become ready within 60s. Last 40 lines of hardhat_node.log:"
  tail -n 40 "$PROJECT_DIR/hardhat_node.log"
  exit 1
fi
echo "== Hardhat node is up (took ~${i}s) =="

echo "== Deploying DocumentRegistry smart contract =="
node scripts/deploy.js

echo "== Starting Express application server =="
node server/index.js > "$PROJECT_DIR/server.log" 2>&1 &
SERVER_PID=$!

echo "== Waiting for Express server to accept connections on :4000 =="
READY=0
for i in $(seq 1 30); do
  if curl -sS -o /dev/null http://127.0.0.1:4000/; then
    READY=1
    break
  fi
  sleep 1
done

if [ "$READY" -ne 1 ]; then
  echo "!! Express server did not become ready within 30s. Last 40 lines of server.log:"
  tail -n 40 "$PROJECT_DIR/server.log"
  exit 1
fi
echo "== Express server is up (took ~${i}s) =="
cat "$PROJECT_DIR/server.log"

echo ""
echo "== Preparing demo files =="
mkdir -p "$PROJECT_DIR/demo-files"
echo "UNIVERSITY OF LAGOS - B.Sc Computer Science - Certificate No: UL/CSC/2021/00456 - Awarded to: Ifeoma Nwachukwu - Class: Second Class Upper - Date: 14 July 2021" > demo-files/certificate_original.txt
cp demo-files/certificate_original.txt demo-files/certificate_tampered.txt
sed -i 's/Second Class Upper/First Class/' demo-files/certificate_tampered.txt
echo "STATE LAND REGISTRY - Certificate of Occupancy - Plot 14B Ikorodu Layout - Owner: Adewale Balogun" > demo-files/unrelated_document.txt

echo ""
echo "== STEP 1: Register the original certificate on-chain (as University issuer) =="
curl -sS -X POST http://localhost:4000/api/register \
  -F "issuerKey=university" \
  -F "issuerName=University of Lagos Registry" \
  -F "issuerEmail=registry@unilag.edu.ng" \
  -F "documentType=Bachelor Degree Certificate" \
  -F "document=@demo-files/certificate_original.txt" | tee "$PROJECT_DIR/step1_register.json"
echo ""

echo ""
echo "== STEP 2: Verify the SAME unaltered file (expect VERIFIED) =="
curl -sS -X POST http://localhost:4000/api/verify \
  -F "document=@demo-files/certificate_original.txt" | tee "$PROJECT_DIR/step2_verify_original.json"
echo ""

echo ""
echo "== STEP 3: Verify a TAMPERED copy (grade changed from Second Class Upper to First Class) — expect NOT FOUND / hash mismatch =="
curl -sS -X POST http://localhost:4000/api/verify \
  -F "document=@demo-files/certificate_tampered.txt" | tee "$PROJECT_DIR/step3_verify_tampered.json"
echo ""

echo ""
echo "== STEP 4: Verify a completely UNRELATED document — expect NOT FOUND =="
curl -sS -X POST http://localhost:4000/api/verify \
  -F "document=@demo-files/unrelated_document.txt" | tee "$PROJECT_DIR/step4_verify_unrelated.json"
echo ""

echo ""
echo "== STEP 5: Register the land registry document (as State Land Registry issuer) =="
curl -sS -X POST http://localhost:4000/api/register \
  -F "issuerKey=landRegistry" \
  -F "issuerName=Lagos State Land Registry" \
  -F "issuerEmail=records@lagoslandregistry.gov.ng" \
  -F "documentType=Certificate of Occupancy" \
  -F "document=@demo-files/unrelated_document.txt" | tee "$PROJECT_DIR/step5_register_land.json"
echo ""

echo ""
echo "== STEP 6: Re-verify that same land document (expect VERIFIED) =="
curl -sS -X POST http://localhost:4000/api/verify \
  -F "document=@demo-files/unrelated_document.txt" | tee "$PROJECT_DIR/step6_verify_land.json"
echo ""

echo ""
echo "== Audit: all registered documents =="
curl -sS http://localhost:4000/api/documents | tee "$PROJECT_DIR/audit_documents.json"
echo ""
echo "== Audit: all verification logs =="
curl -sS http://localhost:4000/api/logs | tee "$PROJECT_DIR/audit_logs.json"
echo ""

echo "DONE — server is running at http://localhost:4000 (open it in your browser)"