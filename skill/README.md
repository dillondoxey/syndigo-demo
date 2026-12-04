# Level Up Games & Hobby · Syndigo demo

Connect a local ChatGPT Work conversation to the mock catalog to review product data and save approved changes.

## Run the demo in ChatGPT desktop on this Mac

Use **ChatGPT → Work → Local** (sometimes labeled **Work locally**) for the home-lab demo. ChatGPT runs the Syndigo tools on this Mac. Review its proposed edits in the conversation and watch the product record update in the browser. This route uses the local mock and needs no public endpoint. Local Work availability depends on your account and workspace. For a hosted Chat conversation, see the separate setup below. [OpenAI desktop guide](https://learn.chatgpt.com/docs/app) · [Local and cloud Work](https://learn.chatgpt.com/docs/use-chatgpt)

1. **Open the mock catalog.** Look for **Level Up Games & Hobby** and 24 products. Leave it open in a browser tab. If it does not load, start the local service using the commands below. [Open catalog](http://127.0.0.1:4010/#catalog)
2. **Open a local Work conversation.** In the ChatGPT Mac app, choose **ChatGPT**, switch the composer to **Work**, choose local execution, and open the root of this checkout as the project folder. Start a fresh conversation in that folder. [ChatGPT desktop](https://learn.chatgpt.com/docs/app)
3. **Connect the Syndigo tools.** In desktop **Settings → MCP servers**, check for an enabled server named `syndigo_demo`. The checkout includes a project configuration. A new checkout may require trusting the project before the client loads it. If it is missing, choose **Add server** and use the values below. Save, select **Restart** for the server, and return to a new local Work conversation. [Desktop MCP settings](https://learn.chatgpt.com/docs/extend/mcp?surface=app) · [Project configuration](../.codex/config.toml)

   | Setting | Value |
   |---|---|
   | Name | `syndigo_demo` |
   | Transport | `STDIO` |
   | Command | `/bin/sh` |
   | Argument (one entry) | Absolute path printed by `realpath syndigo-mcp/local-demo.sh` from the project root |
   | Working directory, if requested | Project root (run `pwd` there) |

   The launcher supplies the fixture credentials and enables writes to the mock. If the server reports `node: command not found`, add the environment variable `PATH` with value `/opt/homebrew/bin:/usr/bin:/bin` in that server’s settings, then restart it.

4. **Select the enrichment skill.** Type `@` in the composer and look for **syndigo-product-enrichment**. If it is missing and your workspace permits skill uploads, open **Plugins → Skills → Add → Upload from your computer**, select the supplied ZIP and confirm it appears under **Installed** after scanning. Start a fresh conversation and select it. For a local session without workspace upload access, attach the supplied `SKILL.md` and say **“Follow the attached Syndigo enrichment workflow using the connected Syndigo tools.”** An attachment supplies the instructions for that conversation. [Skill ZIP](syndigo-product-enrichment.zip) · [SKILL.md](syndigo-product-enrichment/SKILL.md) · [OpenAI skill setup](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)

5. **Verify the connection before editing products.** Send this read-only prompt.

   > Call syndigo_test_connection and show me the environment, base URL and write setting. Then use syndigo_search_products to look up UPC 814743016934 and tell me the product name. Make no changes.

   Expect **mock**, **http://127.0.0.1:4010**, **writes enabled**, and **WindBots** by Thames & Kosmos. Check that the response includes actual Syndigo tool activity. If the tools are missing, check the local execution setting and server status before starting the proposal.

### Start the mock if the catalog is offline

On an already-built checkout, run this in Terminal and leave it open during the demo.

```sh
npm run demo:offline
```

For a fresh checkout, run `npm run setup` first. [Requirements and setup](../README.md)

The skill uses a denied edit to learn how the reviewer makes that decision. The owner’s daily email pairs the reviewer’s feedback with a specific check they can add to the skill. For a team using personal laptops, configure the shared inbox on each connector. [Feedback demo and email setup](docs/EMPLOYEE_FEEDBACK.md)

## Hosted Chat setup after a public endpoint is commissioned

Use this route for a regular hosted Chat conversation. The project’s public MCP endpoint is still unassigned. Once it is available, register the connection in the workspace on the web, then check that the installed plugin is available in a new Chat conversation in the desktop app. OpenAI documents custom MCP registration on the web and plugin use across supported desktop conversations. [Deployment status](../mock-syndigo/deploy/DEPLOYMENT.md) · [OpenAI plugin availability](https://learn.chatgpt.com/docs/plugins)

1. Use ChatGPT **on the web** in a Business or Enterprise/Edu workspace with permission to create custom MCP connections. In the sidebar open **Plugins**, select **+ → Add custom MCP server**, name the connection **Syndigo demo**, paste the private HTTPS MCP URL from the presenter’s deployment handoff and choose **No authentication**. Acknowledge the server warning, create the plugin, review the advertised tools and install it. For the legacy interface, use **Settings → Apps → Create**, enter the same URL and authentication option, select **Scan Tools**, then **Create**. [OpenAI custom MCP connection guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
2. Open **Plugins → Skills → Add → Upload from your computer**. Select the skill archive below. After the scan, confirm the skill is available under **Installed** or install it if prompted. Upload and installation depend on workspace permissions. [Skill ZIP](syndigo-product-enrichment.zip) · [OpenAI skill setup](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)
3. In ChatGPT desktop, switch to the same workspace, start a new **Chat**, type **@** and select **Syndigo demo** if available. If the custom connection is only offered on the web for your account, use the same workspace at chatgpt.com. Run the sound check above, expecting the deployed mock to report its guest-loopback API URL. Open the guest’s LAN catalog on the presenter’s computer and inspect the product record alongside the conversation. A hosted connection requires separate end-to-end verification in the intended workspace. [OpenAI guidance on supported surfaces](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## Verify the connection and API

Run `npm test` at the project root to exercise the local mock API, MCP transports and feedback worker on disposable instances. [Mock API](../mock-syndigo/README.md)
